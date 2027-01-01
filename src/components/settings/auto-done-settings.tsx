import { CopyIcon, KebabHorizontalIcon, PencilIcon, PlusIcon, TrashIcon } from '@primer/octicons-react';
import { ActionList, ActionMenu, Button, Dialog, IconButton, Stack, Text, ToggleSwitch } from '@primer/react';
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
import { sortAutoDoneRules } from './auto-done-order';
import { describeAutoDoneRule, sentenceText, type SentencePart } from './auto-done-sentence';
import styles from './auto-done-settings.module.css';
import { RuleSentence } from './rule-sentence';
import { SectionIntro } from './section-intro';
import { SettingSection } from './setting-section';
import { SettingSaveError } from './setting-save-error';

const INTRO = [
  'Choose which issues and pull requests to mark as done automatically.',
  "When an issue or pull request meets a rule's conditions, it's marked as done on GitHub and hidden in GitThreads, regardless of new updates.",
  'A rule takes effect only for activity that happens after you turn it on.',
];

type Suggestion = { name: string; description: string; conditions: AutoDoneFilterConditions };

/** The name is plain text, so a suggestion doesn't look like a saved rule. */
const SUGGESTIONS: Suggestion[] = [
  {
    name: 'Merged or closed pull requests authored by bots',
    description: "When a pull request from a bot, such as Dependabot, is merged or closed, it's marked as done.",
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
    description: "When someone else's pull request is merged or closed, it's marked as done.",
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
    description: "After your pull request is merged and its branch is deleted, it's marked as done.",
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

/** What keeps a matching thread in the inbox, whichever rule matches it. */
function Exceptions() {
  const leadId = useId();
  return (
    <Stack gap="tight">
      <Text id={leadId} as="p" size="medium" className={styles.line}>
        Even when a thread matches a rule, it isn't marked as done if:
      </Text>
      <ul aria-labelledby={leadId} className={styles.exceptions}>
        <li>
          It's still in <Text weight="semibold">Mentioned you</Text>.
        </li>
        <li>It has a reminder.</li>
        <li>
          Its status isn't merged or closed, and it's still in <Text weight="semibold">Requested your review</Text> or <Text weight="semibold">Assigned you</Text>.
        </li>
        <li>It's your merged pull request, and its branch still exists.</li>
      </ul>
    </Stack>
  );
}

// Selectors rather than elements, because Add rule and an edited rule's button leave the page while the form is open.
const ADD_BUTTON = '[data-auto-done-add]';
const ruleButton = (id: number) => `[data-auto-done-rule="${id}"]`;

function moreButton(id: number): HTMLElement | null {
  return document.querySelector<HTMLElement>(ruleButton(id));
}

/** With a `ruleId`, the form takes that rule's place. Without one, it is for a new rule and sits under the list, in place of Add rule. */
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
  const [menuOpen, setMenuOpen] = useState(false);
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
              <ActionMenu open={menuOpen} onOpenChange={(open) => setMenuOpen(open && !formOpen)}>
                <ActionMenu.Anchor>
                  <IconButton
                    icon={KebabHorizontalIcon}
                    aria-label={`More actions for ${sentenceText(sentence)}`}
                    description="More actions"
                    aria-describedby={deleteFailed ? deleteErrorId : undefined}
                    aria-disabled={formOpen}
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
              {description}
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
  /**
   * Filled when the page opens with no rules. Adding a suggestion removes only that one. Add rule and any save from the form clear the
   * list, so a suggestion is never offered beside a rule that could cover it.
   */
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [suggestionFailed, setSuggestionFailed] = useState<string | null>(null);
  const addingRef = useRef(false);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const focusNextRef = useRef<string | null>(null);
  const suggestionsTitleId = useId();

  useEffect(() => {
    if (form === null && focusNextRef.current !== null) {
      focusAfterLastInput(document.querySelector<HTMLElement>(focusNextRef.current));
      focusNextRef.current = null;
    }
  }, [form, rules]);

  function closeForm(focus: string) {
    focusNextRef.current = focus;
    setForm(null);
  }

  function saved(rule: AutoDoneFilter) {
    setSuggestions([]);
    setRules((current) => (current.some((other) => other.id === rule.id) ? current.map((other) => (other.id === rule.id ? rule : other)) : [...current, rule]));
    closeForm(ruleButton(rule.id));
  }

  useEffect(() => {
    let active = true;
    void Promise.all([getAutoDoneRules(), getAutoDoneChoices()]).then(([loadedRules, loadedChoices]) => {
      if (active) {
        // Sorted only here, so a rule the user adds or edits stays where they left it until the next visit.
        setRules(sortAutoDoneRules(loadedRules));
        setSuggestions(loadedRules.length === 0 ? SUGGESTIONS : []);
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
      throw new Error('Suggested rules cover disjoint authors');
    }
    setSuggestions((current) => current.filter((suggestion) => suggestion.name !== name));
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
    focusAfterLastInput(neighbor ? moreButton(neighbor.id) : headingRef.current);
    setRules((current) => current.filter((rule) => rule.id !== id));
  }

  const formElement = form && choices ? <AutoDoneForm ruleId={form.ruleId} rules={rules} initialRows={form.rows} choices={choices} onSaved={saved} onCancel={() => closeForm(form.openedBy)} /> : null;
  const addingRule = form !== null && form.ruleId === null;

  // Hidden while the form is open. An added suggestion's button disappears, and its rule can't take focus until the form closes.
  const suggestionItem =
    suggestions.length > 0 && form === null ? (
      <Stack gap="cozy" padding="normal" className={styles.suggestions}>
        <Title level="box" as="h3" id={suggestionsTitleId}>
          Suggested rules
        </Title>
        <ul aria-labelledby={suggestionsTitleId} className={styles.suggestionList}>
          {suggestions.map((suggestion) => (
            <SuggestionRow key={suggestion.name} name={suggestion.name} description={suggestion.description} addFailed={suggestionFailed === suggestion.name} onAdd={() => void addSuggestion(suggestion)} />
          ))}
        </ul>
      </Stack>
    ) : null;

  return (
    <Stack gap="spacious">
      <Stack gap="condensed">
        <SectionIntro paragraphs={INTRO} />
        <Exceptions />
      </Stack>
      {choices ? (
        <Stack gap={addingRule ? 'spacious' : 'normal'}>
          {rules.length > 0 ? (
            <div className={styles.box}>
              <ul aria-label="Rules" className={styles.rules}>
                {rules.map((rule) =>
                  rule.id === form?.ruleId ? (
                    <li key="form" className={styles.editing}>
                      {formElement}
                    </li>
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
              </ul>
              {suggestionItem ? (
                <Stack gap="none" padding="normal">
                  {suggestionItem}
                </Stack>
              ) : null}
            </div>
          ) : addingRule ? null : (
            <div className={styles.box}>
              <Stack gap="normal" padding="normal">
                <Text as="p" size="medium" className={styles.empty}>
                  No rules yet.
                </Text>
                {suggestionItem}
              </Stack>
            </div>
          )}
          {addingRule ? <SettingSection>{formElement}</SettingSection> : null}
          {form === null ? (
            <Stack direction="horizontal" gap="none">
              <Button
                type="button"
                leadingVisual={PlusIcon}
                data-auto-done-add
                onClick={() => {
                  setSuggestions([]);
                  setForm({ ruleId: null, rows: newDraft(), openedBy: ADD_BUTTON });
                }}
              >
                Add rule
              </Button>
            </Stack>
          ) : null}
        </Stack>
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
