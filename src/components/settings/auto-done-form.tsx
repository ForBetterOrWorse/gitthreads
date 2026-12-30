import { PlusIcon } from '@primer/octicons-react';
import { Button, Stack, Text } from '@primer/react';
import { InlineMessage } from '@primer/react/experimental';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { focusAfterLastInput } from '../../hooks/focus-pane';
import type { AutoDoneFilter } from '../../ipc/bindings/AutoDoneFilter';
import type { AutoDoneFilterChoices } from '../../ipc/bindings/AutoDoneFilterChoices';
import type { AutoDoneFilterConditions } from '../../ipc/bindings/AutoDoneFilterConditions';
import type { AutoDoneFilterSave } from '../../ipc/bindings/AutoDoneFilterSave';
import type { AutoDoneOverlap } from '../../ipc/bindings/AutoDoneOverlap';
import type { AutoDoneOverlapKind } from '../../ipc/bindings/AutoDoneOverlapKind';
import { checkAutoDoneOverlaps, countAutoDoneMatches, saveAutoDoneRule } from '../../ipc/commands';
import { AUTO_DONE_RULE_COVERED, AUTO_DONE_RULE_EXISTS, AUTO_DONE_RULE_SAVE_FAILED, describeAutoDoneOverlap } from '../feedback/github-errors';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { Title } from '../title';
import { conditionsFromDraft, describeDraft, describeMatches, draftProblems, draftSubject, emptyRow, isComplete, replaceRow, type DraftRow, type StillShown } from './auto-done-draft';
import styles from './auto-done-form.module.css';
import { describeAutoDoneRule, sentenceText } from './auto-done-sentence';
import { ConditionRow } from './condition-row';
import { NamedRulesBanner, type NamedRulesMessage } from './named-rules-banner';

/** What the core answers about a complete draft, or `null` while unknown. An answer for an earlier question is dropped. */
function useDraftAnswer<Question, Answer>(question: Question | null, ask: (question: Question) => Promise<Answer>): Answer | null {
  const key = question === null ? null : JSON.stringify(question);
  const [answered, setAnswered] = useState<{ key: string; answer: Answer } | null>(null);

  useEffect(() => {
    if (key === null) {
      return;
    }
    let current = true;
    ask(JSON.parse(key) as Question).then(
      (answer) => {
        if (current) {
          setAnswered({ key, answer });
        }
      },
      // The rule can be saved without the answer, so a failure only leaves out what it would show.
      () => undefined
    );
    return () => {
      current = false;
    };
  }, [key, ask]);

  return answered !== null && answered.key === key ? answered.answer : null;
}

/** `rulesOn` holds the ids of the rules that are on, so switching one asks again. */
type OverlapQuestion = { id: number | null; conditions: AutoDoneFilterConditions; rulesOn: number[] };

function askOverlaps({ id, conditions }: OverlapQuestion): Promise<AutoDoneOverlap[]> {
  return checkAutoDoneOverlaps(id, conditions);
}

/** In order of how much each one matters to the user. */
const OVERLAP_KINDS: AutoDoneOverlapKind[] = ['draftExclusionIgnored', 'otherExclusionIgnored', 'hidesResponses', 'covers'];

type SaveError = {
  text: string;
  /** The rule that keeps this one from being saved, when the error is about one. */
  coveredBy: number | null;
};

/** The matches that stay in the inbox: a list when both open and ended ones can, else one sentence. */
function StillShownText({ open, ended }: StillShown) {
  const listedIn = (
    <>
      {ended} <Text weight="semibold">Mentioned you</Text>
    </>
  );
  if (open === null || ended === null) {
    return (
      <Text as="p" size="medium" className={styles.line}>
        {open ?? listedIn}.
      </Text>
    );
  }
  return (
    <div>
      <Text as="p" size="medium" className={styles.line}>
        This rule won't mark these as done:
      </Text>
      <ul className={styles.stillShown}>
        <li>{open}</li>
        <li>{listedIn}</li>
      </ul>
    </div>
  );
}

type AutoDoneFormProps = {
  /** The rule being edited, or `null` for a new one. */
  ruleId: number | null;
  /** Every saved rule. */
  rules: AutoDoneFilter[];
  initialRows: DraftRow[];
  choices: AutoDoneFilterChoices;
  onSaved: (rule: AutoDoneFilter) => void;
  onCancel: () => void;
};

export function AutoDoneForm({ ruleId, rules, initialRows, choices, onSaved, onCancel }: AutoDoneFormProps) {
  const [rows, setRows] = useState(initialRows);
  const [submitted, setSubmitted] = useState(false);
  const [saveError, setSaveError] = useState<SaveError | null>(null);
  const [addedKey, setAddedKey] = useState<number | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const rowsRef = useRef<HTMLUListElement>(null);
  const savingRef = useRef(false);
  const titleId = useId();
  const tooBroadId = useId();

  const problems = draftProblems(rows);
  const complete = isComplete(problems);
  const conditions = complete ? conditionsFromDraft(rows) : null;
  const rulesOn = rules.filter((rule) => rule.enabled).map((rule) => rule.id);
  const count = useDraftAnswer(conditions, countAutoDoneMatches);
  const overlaps = useDraftAnswer(conditions && { id: ruleId, conditions, rulesOn }, askOverlaps);
  const warnings = OVERLAP_KINDS.map((kind): NamedRulesMessage => {
    const named = rules.filter((rule) => overlaps?.some((overlap) => overlap.kind === kind && overlap.ruleId === rule.id));
    return { text: describeAutoDoneOverlap(kind, named.length, draftSubject(rows)), rules: named };
  }).filter((warning) => warning.rules.length > 0);
  // Turning off the rule that covers this one lets it be saved.
  const coveringRules = rules.filter((rule) => rule.enabled && rule.id === saveError?.coveredBy);
  const shownError = saveError?.coveredBy != null && coveringRules.length === 0 ? null : saveError;
  const description = complete ? describeDraft(rows) : null;
  const tooBroad = submitted ? problems.tooBroad : null;
  const spoken = (text: string, named: AutoDoneFilter[]) => [text, ...named.map((rule) => sentenceText(describeAutoDoneRule(rule.conditions, choices)))].join(' ');
  useAnnounceOnShow(shownError && spoken(shownError.text, coveringRules));
  useAnnounceOnShow(overlaps === null ? undefined : warnings.map((warning) => spoken(warning.text, warning.rules)).join(' ') || null);

  function rowElement(index: number): HTMLElement | undefined {
    return rowsRef.current?.querySelectorAll<HTMLElement>('li')[index];
  }

  // A frame later, so the Enter that opened the form from a menu can't also press the button that takes focus.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      formRef.current?.scrollIntoView({ block: 'nearest' });
      const empty = initialRows.findIndex((row) => row.values.length === 0);
      focusAfterLastInput(rowElement(Math.max(empty, 0))?.querySelector<HTMLElement>('[data-choose]'));
    });
    return () => cancelAnimationFrame(frame);
  }, [initialRows]);

  useEffect(() => {
    if (addedKey !== null) {
      focusAfterLastInput(rowElement(rows.findIndex((row) => row.key === addedKey))?.querySelector<HTMLElement>('button'));
      setAddedKey(null);
    }
  }, [addedKey, rows]);

  function change(next: DraftRow[]) {
    setSaveError(null);
    setRows(next);
  }

  function addRow() {
    const key = Math.max(...rows.map((row) => row.key)) + 1;
    change([...rows, emptyRow(key)]);
    setAddedKey(key);
  }

  // The neighbor takes focus before the row leaves, because it stays in the page.
  function removeRow(index: number) {
    const next = rowElement(index + 1)?.querySelector<HTMLElement>('button');
    focusAfterLastInput(next ?? rowElement(index - 1)?.querySelector<HTMLElement>('[data-choose]'));
    change(rows.filter((_, other) => other !== index));
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (savingRef.current) {
      return;
    }
    // Rendered before focus moves, so a screen reader reads the message with the button.
    flushSync(() => {
      setSubmitted(true);
      setSaveError(null);
    });
    if (!complete) {
      const empty = rows.findIndex((row) => problems.rows.has(row.key));
      focusAfterLastInput(empty === -1 ? formRef.current?.querySelector<HTMLElement>('[data-add-condition]') : rowElement(empty)?.querySelector<HTMLElement>('[data-choose]'));
      return;
    }
    savingRef.current = true;
    let result: AutoDoneFilterSave;
    try {
      result = await saveAutoDoneRule(ruleId, conditionsFromDraft(rows));
    } catch {
      setSaveError({ text: AUTO_DONE_RULE_SAVE_FAILED, coveredBy: null });
      return;
    } finally {
      savingRef.current = false;
    }
    if (result.kind === 'alreadyExists') {
      setSaveError({ text: AUTO_DONE_RULE_EXISTS, coveredBy: null });
    } else if (result.kind === 'coveredBy') {
      setSaveError({ text: AUTO_DONE_RULE_COVERED, coveredBy: result.ruleId });
    } else {
      onSaved(result.rule);
    }
  }

  return (
    <form ref={formRef} aria-label={ruleId === null ? 'Add rule' : 'Edit rule'} className={styles.form} onSubmit={(event) => void save(event)}>
      <Stack gap="normal">
        <Stack gap="none">
          <Title level="box" as="h4" id={titleId}>
            Mark as done when all of these match
          </Title>
          <ul ref={rowsRef} aria-labelledby={titleId} className={styles.rows}>
            {rows.map((row, index) => (
              <ConditionRow key={row.key} row={row} rows={rows} choices={choices} error={submitted ? problems.rows.get(row.key) : undefined} onChange={(next) => change(replaceRow(rows, next))} onRemove={() => removeRow(index)} />
            ))}
          </ul>
          <Stack direction="horizontal" justify="end" gap="none">
            <Button type="button" leadingVisual={PlusIcon} aria-describedby={tooBroad ? tooBroadId : undefined} data-add-condition onClick={addRow}>
              Add condition
            </Button>
          </Stack>
        </Stack>
        {tooBroad ? (
          <InlineMessage id={tooBroadId} variant="critical">
            {tooBroad}
          </InlineMessage>
        ) : null}
        {description ? (
          <Stack gap="condensed">
            <Text as="p" size="medium" className={styles.line}>
              {count === null ? null : `${describeMatches(rows, count)} `}
              {description.effect}
            </Text>
            <StillShownText {...description.stillShown} />
          </Stack>
        ) : null}
        {shownError && coveringRules.length > 0 ? (
          <NamedRulesBanner variant="critical" title="Rule not needed" messages={[{ text: shownError.text, rules: coveringRules }]} choices={choices} />
        ) : warnings.length > 0 ? (
          <NamedRulesBanner variant="warning" title="Effect on other rules" messages={warnings} choices={choices} />
        ) : null}
        <Stack direction="horizontal" align="center" gap="condensed" wrap="wrap">
          <Button type="submit" variant="primary">
            Save rule
          </Button>
          <Button type="button" onClick={onCancel}>
            Cancel
          </Button>
          {shownError && coveringRules.length === 0 ? <InlineMessage variant="critical">{shownError.text}</InlineMessage> : null}
        </Stack>
      </Stack>
    </form>
  );
}
