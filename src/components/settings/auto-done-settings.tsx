import { CopyIcon, KebabHorizontalIcon, PencilIcon, PlusIcon, TrashIcon } from '@primer/octicons-react';
import { ActionList, ActionMenu, Button, Dialog, IconButton, Stack, Text, ToggleSwitch } from '@primer/react';
import { InlineMessage } from '@primer/react/experimental';
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { focusAfterLastInput } from '../../hooks/focus-pane';
import type { AutoDoneFilter } from '../../ipc/bindings/AutoDoneFilter';
import type { AutoDoneFilterChoices } from '../../ipc/bindings/AutoDoneFilterChoices';
import type { AutoDoneFilterConditions } from '../../ipc/bindings/AutoDoneFilterConditions';
import { deleteAutoDoneRule, getAutoDoneChoices, getAutoDoneRules, setAutoDoneRuleEnabled } from '../../ipc/commands';
import { AUTO_DONE_RULE_DELETE_FAILED } from '../feedback/github-errors';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { draftFromConditions, newDraft, type DraftRow } from './auto-done-draft';
import { AutoDoneForm } from './auto-done-form';
import { describeAutoDoneRule, sentenceText, type SentencePart } from './auto-done-sentence';
import styles from './auto-done-settings.module.css';
import { ChosenValue } from './chosen-value';
import { SettingSaveError } from './setting-save-error';
import { TitledBox } from './titled-box';

/** Offered while there are no rules. */
const SUGGESTIONS: AutoDoneFilterConditions[] = [
  {
    match: 'all',
    conditions: [
      { field: 'author', op: 'any', values: [{ group: 'bots' }] },
      { field: 'type', op: 'any', values: ['pull-request'] },
      { field: 'status', op: 'any', values: ['merged', 'closed'] },
    ],
  },
  {
    match: 'all',
    conditions: [
      { field: 'author', op: 'any', values: [{ group: 'people' }] },
      { field: 'type', op: 'any', values: ['issue'] },
      { field: 'status', op: 'any', values: ['closed'] },
    ],
  },
  {
    match: 'all',
    conditions: [
      { field: 'author', op: 'any', values: [{ group: 'you' }] },
      { field: 'type', op: 'any', values: ['pull-request'] },
      { field: 'status', op: 'any', values: ['merged'] },
    ],
  },
];

// Selectors rather than elements, because the list leaves the page while the form is open.
const ADD_BUTTON = '[data-auto-done-add]';
const ruleButton = (id: number) => `[data-auto-done-rule="${id}"]`;
const suggestionButton = (index: number) => `[data-auto-done-suggestion="${index}"]`;

function moreButton(id: number): HTMLElement | null {
  return document.querySelector<HTMLElement>(ruleButton(id));
}

type OpenForm = { ruleId: number | null; rows: DraftRow[]; openedBy: string };

function withId(current: ReadonlySet<number>, id: number, present: boolean): Set<number> {
  const next = new Set(current);
  if (present) {
    next.add(id);
  } else {
    next.delete(id);
  }
  return next;
}

/** A rule's sentence, with the values the user chose set apart from the words around them. */
function RuleSentence({ parts }: { parts: SentencePart[] }) {
  return parts.map(({ text, chosen }, index) =>
    chosen ? (
      <ChosenValue key={index} field={chosen}>
        {text}
      </ChosenValue>
    ) : (
      text
    )
  );
}

type RuleRowProps = {
  id: number;
  sentence: SentencePart[];
  enabled: boolean;
  saveFailed: boolean;
  deleteFailed: boolean;
  onChange: (enabled: boolean) => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
};

function RuleRow({ id, sentence, enabled, saveFailed, deleteFailed, onChange, onEdit, onDuplicate, onDelete }: RuleRowProps) {
  const sentenceId = useId();
  const saveErrorId = useId();
  const deleteErrorId = useId();
  const deleteError = deleteFailed ? AUTO_DONE_RULE_DELETE_FAILED : null;
  useAnnounceOnShow(deleteError);

  return (
    <li>
      <Stack gap="none">
        <Stack direction="horizontal" align="start" justify="space-between" gap={{ narrow: 'condensed', regular: 'spacious' }}>
          <Stack.Item grow className={styles.text}>
            <Text id={sentenceId} size="medium" className={styles.sentence}>
              <RuleSentence parts={sentence} />
            </Text>
          </Stack.Item>
          <Stack.Item shrink={false}>
            <Stack direction="horizontal" align="center" gap="condensed">
              <ToggleSwitch aria-labelledby={sentenceId} aria-describedby={saveFailed ? saveErrorId : undefined} size="small" checked={enabled} onChange={onChange} />
              <ActionMenu>
                <ActionMenu.Anchor>
                  <IconButton
                    icon={KebabHorizontalIcon}
                    aria-label={`More actions for ${sentenceText(sentence)}`}
                    description="More actions"
                    aria-describedby={deleteFailed ? deleteErrorId : undefined}
                    data-auto-done-rule={id}
                    variant="invisible"
                    size="small"
                  />
                </ActionMenu.Anchor>
                <ActionMenu.Overlay align="end" width="small">
                  <ActionList>
                    <ActionList.Item onSelect={onEdit}>
                      <ActionList.LeadingVisual>
                        <PencilIcon />
                      </ActionList.LeadingVisual>
                      Edit
                    </ActionList.Item>
                    <ActionList.Item onSelect={onDuplicate}>
                      <ActionList.LeadingVisual>
                        <CopyIcon />
                      </ActionList.LeadingVisual>
                      Duplicate
                    </ActionList.Item>
                    <ActionList.Divider />
                    <ActionList.Item variant="danger" onSelect={onDelete}>
                      <ActionList.LeadingVisual>
                        <TrashIcon />
                      </ActionList.LeadingVisual>
                      Delete
                    </ActionList.Item>
                  </ActionList>
                </ActionMenu.Overlay>
              </ActionMenu>
            </Stack>
          </Stack.Item>
        </Stack>
        <SettingSaveError id={saveErrorId} failed={saveFailed} />
        {deleteError ? (
          <InlineMessage id={deleteErrorId} variant="critical">
            {deleteError}
          </InlineMessage>
        ) : null}
      </Stack>
    </li>
  );
}

type AutoDoneSettingsProps = {
  /** The page's heading, which takes focus when the last rule is deleted. */
  headingRef: RefObject<HTMLHeadingElement | null>;
};

export function AutoDoneSettings({ headingRef }: AutoDoneSettingsProps) {
  const [rules, setRules] = useState<AutoDoneFilter[]>([]);
  const [choices, setChoices] = useState<AutoDoneFilterChoices | null>(null);
  const [saveFailed, setSaveFailed] = useState<ReadonlySet<number>>(new Set());
  const [deleteFailed, setDeleteFailed] = useState<ReadonlySet<number>>(new Set());
  const [confirming, setConfirming] = useState<AutoDoneFilter | null>(null);
  const [form, setForm] = useState<OpenForm | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const afterFormRef = useRef<string | null>(null);
  const rulesTitleId = useId();

  useEffect(() => {
    if (form === null && afterFormRef.current !== null) {
      focusAfterLastInput(document.querySelector<HTMLElement>(afterFormRef.current));
      afterFormRef.current = null;
    }
  }, [form]);

  function closeForm(focus: string) {
    afterFormRef.current = focus;
    setForm(null);
  }

  function saved(rule: AutoDoneFilter) {
    setRules((current) => (current.some((other) => other.id === rule.id) ? current.map((other) => (other.id === rule.id ? rule : other)) : [...current, rule]));
    closeForm(ruleButton(rule.id));
  }

  useEffect(() => {
    let active = true;
    void Promise.all([getAutoDoneRules(), getAutoDoneChoices()]).then(([loadedRules, loadedChoices]) => {
      if (active) {
        setRules(loadedRules);
        setChoices(loadedChoices);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  async function change(id: number, enabled: boolean) {
    try {
      await setAutoDoneRuleEnabled(id, enabled);
    } catch {
      setSaveFailed((current) => withId(current, id, true));
      return;
    }
    setSaveFailed((current) => withId(current, id, false));
    setRules((current) => current.map((rule) => (rule.id === id ? { ...rule, enabled } : rule)));
  }

  function askToDelete(rule: AutoDoneFilter) {
    returnFocusRef.current = moreButton(rule.id);
    setConfirming(rule);
  }

  // The dialog closes first and returns focus to the rule's button, which is where a failure leaves it.
  async function remove(id: number) {
    setConfirming(null);
    setDeleteFailed((current) => withId(current, id, false));
    try {
      await deleteAutoDoneRule(id);
    } catch {
      setDeleteFailed((current) => withId(current, id, true));
      return;
    }
    const index = rules.findIndex((rule) => rule.id === id);
    const neighbor = rules[index + 1] ?? rules[index - 1];
    focusAfterLastInput(neighbor ? moreButton(neighbor.id) : headingRef.current);
    setRules((current) => current.filter((rule) => rule.id !== id));
  }

  if (form && choices) {
    return <AutoDoneForm ruleId={form.ruleId} initialRows={form.rows} choices={choices} onSaved={saved} onCancel={() => closeForm(form.openedBy)} />;
  }

  return (
    <Stack gap="spacious">
      <Stack gap="condensed">
        <Text as="p" size="medium" className={styles.intro}>
          Choose which issues and pull requests to mark as done automatically.
        </Text>
        <Text as="p" size="medium" className={styles.intro}>
          When an issue or pull request meets a rule's conditions, it's marked as done on GitHub and hidden in GitThreads. A rule takes effect only for activity that happens after you turn it on.
        </Text>
      </Stack>
      {choices ? (
        <TitledBox
          title="Rules"
          titleId={rulesTitleId}
          action={
            <Button type="button" size="small" leadingVisual={PlusIcon} data-auto-done-add onClick={() => setForm({ ruleId: null, rows: newDraft(), openedBy: ADD_BUTTON })}>
              Add rule
            </Button>
          }
        >
          {rules.length > 0 ? (
            <ul aria-labelledby={rulesTitleId} className={styles.rules}>
              {rules.map((rule) => (
                <RuleRow
                  key={rule.id}
                  id={rule.id}
                  sentence={describeAutoDoneRule(rule.conditions, choices)}
                  enabled={rule.enabled}
                  saveFailed={saveFailed.has(rule.id)}
                  deleteFailed={deleteFailed.has(rule.id)}
                  onChange={(enabled) => void change(rule.id, enabled)}
                  onEdit={() => setForm({ ruleId: rule.id, rows: draftFromConditions(rule.conditions), openedBy: ruleButton(rule.id) })}
                  onDuplicate={() => setForm({ ruleId: null, rows: draftFromConditions(rule.conditions), openedBy: ruleButton(rule.id) })}
                  onDelete={() => askToDelete(rule)}
                />
              ))}
            </ul>
          ) : (
            <>
              <Text as="p" size="medium" className={styles.empty}>
                Start from a suggestion, or add your own rule.
              </Text>
              <ul aria-labelledby={rulesTitleId} className={styles.rules}>
                {SUGGESTIONS.map((conditions, index) => {
                  const sentence = describeAutoDoneRule(conditions, choices);
                  return (
                    <li key={index}>
                      <Stack direction="horizontal" align="start" justify="space-between" gap="condensed">
                        <Stack.Item grow className={styles.text}>
                          <Text size="medium" className={styles.sentence}>
                            <RuleSentence parts={sentence} />
                          </Text>
                        </Stack.Item>
                        <Stack.Item shrink={false}>
                          <Button
                            type="button"
                            size="small"
                            aria-label={`Use suggestion: ${sentenceText(sentence)}`}
                            data-auto-done-suggestion={index}
                            onClick={() => setForm({ ruleId: null, rows: draftFromConditions(conditions), openedBy: suggestionButton(index) })}
                          >
                            Use
                          </Button>
                        </Stack.Item>
                      </Stack>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </TitledBox>
      ) : null}
      {confirming && choices ? (
        <Dialog
          role="alertdialog"
          title="Delete this rule?"
          width="large"
          returnFocusRef={returnFocusRef}
          onClose={() => setConfirming(null)}
          footerButtons={[
            { buttonType: 'default', content: 'Cancel', autoFocus: true, onClick: () => setConfirming(null) },
            { buttonType: 'danger', content: 'Delete', onClick: () => void remove(confirming.id) },
          ]}
        >
          <Stack gap="normal">
            <Text as="p" size="medium" className={styles.line}>
              <RuleSentence parts={describeAutoDoneRule(confirming.conditions, choices)} />.
            </Text>
            <Text as="p" size="medium" className={styles.line}>
              Threads this rule already marked as done stay done.
            </Text>
          </Stack>
        </Dialog>
      ) : null}
    </Stack>
  );
}
