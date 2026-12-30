import { CopyIcon, KebabHorizontalIcon, PencilIcon, PlusIcon, TrashIcon } from '@primer/octicons-react';
import { ActionList, ActionMenu, Button, Dialog, IconButton, Stack, Text, ToggleSwitch, VisuallyHidden } from '@primer/react';
import { InlineMessage } from '@primer/react/experimental';
import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { focusAfterLastInput } from '../../hooks/focus-pane';
import type { AutoDoneFilter } from '../../ipc/bindings/AutoDoneFilter';
import type { AutoDoneFilterChoices } from '../../ipc/bindings/AutoDoneFilterChoices';
import type { AutoDoneFilterConditions } from '../../ipc/bindings/AutoDoneFilterConditions';
import type { AutoDoneFilterSave } from '../../ipc/bindings/AutoDoneFilterSave';
import { deleteAutoDoneRule, getAutoDoneChoices, getAutoDoneRules, saveAutoDoneRule, setAutoDoneRuleEnabled } from '../../ipc/commands';
import { AUTO_DONE_RULE_DELETE_FAILED, AUTO_DONE_RULE_SAVE_FAILED } from '../feedback/github-errors';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { Title } from '../title';
import { draftFromConditions, newDraft, type DraftRow } from './auto-done-draft';
import { AutoDoneForm } from './auto-done-form';
import { describeAutoDoneRule, sentenceText, type SentencePart } from './auto-done-sentence';
import styles from './auto-done-settings.module.css';
import { RuleSentence } from './rule-sentence';
import { SectionIntro } from './section-intro';
import { SettingSaveError } from './setting-save-error';
import { TitledBox } from './titled-box';

const INTRO = [
  'Choose which issues and pull requests to mark as done automatically.',
  "When an issue or pull request meets a rule's conditions, it's marked as done on GitHub and hidden in GitThreads. A rule takes effect only for activity that happens after you turn it on.",
];

/** The description runs on into "unless it has a mention of you that's still in Mentioned you.", because that holds for every suggestion. */
type Suggestion = { name: string; description: string; conditions: AutoDoneFilterConditions };

/** The name is plain text, so a suggestion doesn't look like a saved rule. */
const SUGGESTIONS: Suggestion[] = [
  {
    name: 'Merged or closed pull requests authored by bots',
    description: "When a pull request from a bot, such as Dependabot, is merged or closed, it's marked as done",
    conditions: {
      match: 'all',
      conditions: [
        { field: 'author', op: 'any', values: [{ group: 'bots' }] },
        { field: 'type', op: 'any', values: ['pull-request'] },
        { field: 'status', op: 'any', values: ['merged', 'closed'] },
      ],
    },
  },
  {
    name: 'Merged or closed pull requests authored by other people',
    description: "When someone else's pull request is merged or closed, it's marked as done",
    conditions: {
      match: 'all',
      conditions: [
        { field: 'author', op: 'any', values: [{ group: 'people' }] },
        { field: 'type', op: 'any', values: ['pull-request'] },
        { field: 'status', op: 'any', values: ['merged', 'closed'] },
      ],
    },
  },
  {
    name: 'Merged pull requests authored by you',
    description: "After your pull request is merged, it stays in your inbox until its branch is deleted. Then it's marked as done",
    conditions: {
      match: 'all',
      conditions: [
        { field: 'author', op: 'any', values: [{ group: 'you' }] },
        { field: 'type', op: 'any', values: ['pull-request'] },
        { field: 'status', op: 'any', values: ['merged'] },
      ],
    },
  },
];

// Selectors rather than elements, because a rule's button leaves the page while the rule is edited.
const ADD_BUTTON = '[data-auto-done-add]';
const ruleButton = (id: number) => `[data-auto-done-rule="${id}"]`;

function moreButton(id: number): HTMLElement | null {
  return document.querySelector<HTMLElement>(ruleButton(id));
}

/** Why nothing else can be added or edited while the form is open. */
const FORM_OPEN = 'Save or cancel the rule you have open first.';

/** With a `ruleId`, the form takes that rule's place. Without one, it is for a new rule and sits after the last rule. */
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

type RuleRowProps = {
  id: number;
  sentence: SentencePart[];
  enabled: boolean;
  saveFailed: boolean;
  deleteFailed: boolean;
  /** The form is open for another rule. */
  formOpen: boolean;
  onChange: (enabled: boolean) => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
};

function RuleRow({ id, sentence, enabled, saveFailed, deleteFailed, formOpen, onChange, onEdit, onDuplicate, onDelete }: RuleRowProps) {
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
                    <ActionList.Item inactiveText={formOpen ? FORM_OPEN : undefined} onSelect={onEdit}>
                      <ActionList.LeadingVisual>
                        <PencilIcon />
                      </ActionList.LeadingVisual>
                      Edit
                    </ActionList.Item>
                    <ActionList.Item inactiveText={formOpen ? FORM_OPEN : undefined} onSelect={onDuplicate}>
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

type SuggestionRowProps = { name: string; description: string; addFailed: boolean; onAdd: () => void };

function SuggestionRow({ name, description, addFailed, onAdd }: SuggestionRowProps) {
  const descriptionId = useId();
  const errorId = useId();
  const error = addFailed ? AUTO_DONE_RULE_SAVE_FAILED : null;
  useAnnounceOnShow(error);

  return (
    <li>
      <Stack direction="horizontal" align="start" justify="space-between" gap="spacious">
        <Stack.Item grow className={styles.text}>
          <Stack gap="tight">
            <Text size="medium">{name}</Text>
            <Text id={descriptionId} size="small" className={styles.suggestionDescription}>
              {description} unless it has a mention of you that's still in <Text weight="semibold">Mentioned you</Text>.
            </Text>
          </Stack>
        </Stack.Item>
        <Stack.Item shrink={false}>
          <Button type="button" size="small" aria-label={`Add suggested rule: ${name}`} aria-describedby={error ? `${descriptionId} ${errorId}` : descriptionId} onClick={onAdd}>
            Add
          </Button>
        </Stack.Item>
      </Stack>
      {error ? (
        <InlineMessage id={errorId} variant="critical">
          {error}
        </InlineMessage>
      ) : null}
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
  /** Set when the page opens with no rules, and cleared by the first save, so deleting that rule doesn't offer them again. */
  const [suggesting, setSuggesting] = useState(false);
  const [suggestionFailed, setSuggestionFailed] = useState<string | null>(null);
  const addingRef = useRef(false);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const focusNextRef = useRef<string | null>(null);
  const rulesTitleId = useId();
  const suggestionsTitleId = useId();
  const formOpenId = useId();

  useEffect(() => {
    if (form === null && focusNextRef.current !== null) {
      // The rule whose menu opened the form can be deleted while the form is open.
      focusAfterLastInput(document.querySelector<HTMLElement>(focusNextRef.current) ?? document.querySelector<HTMLElement>(ADD_BUTTON));
      focusNextRef.current = null;
    }
  }, [form, rules]);

  function closeForm(focus: string) {
    focusNextRef.current = focus;
    setForm(null);
  }

  function saved(rule: AutoDoneFilter) {
    setSuggesting(false);
    setRules((current) => (current.some((other) => other.id === rule.id) ? current.map((other) => (other.id === rule.id ? rule : other)) : [...current, rule]));
    closeForm(ruleButton(rule.id));
  }

  useEffect(() => {
    let active = true;
    void Promise.all([getAutoDoneRules(), getAutoDoneChoices()]).then(([loadedRules, loadedChoices]) => {
      if (active) {
        setRules(loadedRules);
        setSuggesting(loadedRules.length === 0);
        setChoices(loadedChoices);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  async function addSuggestion({ name, conditions }: Suggestion) {
    if (addingRef.current) {
      return;
    }
    addingRef.current = true;
    setSuggestionFailed(null);
    let result: AutoDoneFilterSave;
    try {
      result = await saveAutoDoneRule(null, conditions);
    } catch {
      setSuggestionFailed(name);
      return;
    } finally {
      addingRef.current = false;
    }
    if (result.kind !== 'saved') {
      throw new Error('Suggestions show only while there are no rules');
    }
    setSuggesting(false);
    const { rule } = result;
    focusNextRef.current = ruleButton(rule.id);
    setRules((current) => [...current, rule]);
  }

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
    // The form stands in for the row of the rule being edited, and is all that is left when the last row goes.
    const inForm = document.querySelector<HTMLElement>('[data-choose]');
    focusAfterLastInput((neighbor ? moreButton(neighbor.id) : null) ?? inForm ?? headingRef.current);
    setRules((current) => current.filter((rule) => rule.id !== id));
  }

  const formItem =
    form && choices ? (
      <li key="form">
        <AutoDoneForm ruleId={form.ruleId} rules={rules} initialRows={form.rows} choices={choices} onSaved={saved} onCancel={() => closeForm(form.openedBy)} />
      </li>
    ) : null;

  return (
    <Stack gap="spacious">
      <SectionIntro paragraphs={INTRO} />
      {choices ? (
        <TitledBox
          title="Rules"
          titleId={rulesTitleId}
          action={
            <>
              <Button
                type="button"
                leadingVisual={PlusIcon}
                aria-disabled={form !== null}
                aria-describedby={form ? formOpenId : undefined}
                data-auto-done-add
                onClick={() => {
                  if (!form) {
                    setForm({ ruleId: null, rows: newDraft(), openedBy: ADD_BUTTON });
                  }
                }}
              >
                Add rule
              </Button>
              {form ? <VisuallyHidden id={formOpenId}>{FORM_OPEN}</VisuallyHidden> : null}
            </>
          }
        >
          {rules.length > 0 || formItem ? (
            <ul aria-labelledby={rulesTitleId} className={styles.rules}>
              {rules.map((rule) =>
                rule.id === form?.ruleId ? (
                  formItem
                ) : (
                  <RuleRow
                    key={rule.id}
                    id={rule.id}
                    sentence={describeAutoDoneRule(rule.conditions, choices)}
                    enabled={rule.enabled}
                    saveFailed={saveFailed.has(rule.id)}
                    deleteFailed={deleteFailed.has(rule.id)}
                    formOpen={form !== null}
                    onChange={(enabled) => void change(rule.id, enabled)}
                    onEdit={() => setForm({ ruleId: rule.id, rows: draftFromConditions(rule.conditions), openedBy: ruleButton(rule.id) })}
                    onDuplicate={() => setForm({ ruleId: null, rows: draftFromConditions(rule.conditions), openedBy: ruleButton(rule.id) })}
                    onDelete={() => askToDelete(rule)}
                  />
                )
              )}
              {form?.ruleId === null ? formItem : null}
            </ul>
          ) : (
            <Stack gap="normal" padding="normal">
              <Text as="p" size="medium" className={styles.empty}>
                No rules yet.
              </Text>
              {suggesting ? (
                <Stack gap="cozy" padding="normal" className={styles.suggestions}>
                  <Title level="box" as="h4" id={suggestionsTitleId}>
                    Suggested rules
                  </Title>
                  <ul aria-labelledby={suggestionsTitleId} className={styles.suggestionList}>
                    {SUGGESTIONS.map((suggestion) => (
                      <SuggestionRow key={suggestion.name} name={suggestion.name} description={suggestion.description} addFailed={suggestionFailed === suggestion.name} onAdd={() => void addSuggestion(suggestion)} />
                    ))}
                  </ul>
                </Stack>
              ) : null}
            </Stack>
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
