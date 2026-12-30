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
import { checkAutoDoneOverlaps, countAutoDoneMatches, saveAutoDoneRule } from '../../ipc/commands';
import { AUTO_DONE_RULE_EXISTS, AUTO_DONE_RULE_SAVE_FAILED, describeAutoDoneCovered, describeAutoDoneOverlap, type ExistingRulesText } from '../feedback/github-errors';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { Title } from '../title';
import { conditionsFromDraft, describeDraft, describeMatches, draftProblems, draftSubject, emptyRow, isComplete, replaceRow, type DraftRow, type StillShown } from './auto-done-draft';
import styles from './auto-done-form.module.css';
import { describeAutoDoneRule, sentenceText } from './auto-done-sentence';
import { ConditionRow } from './condition-row';
import { ExistingRulesBanner } from './existing-rules-banner';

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

function askOverlaps({ id, conditions }: OverlapQuestion): Promise<number[]> {
  return checkAutoDoneOverlaps(id, conditions);
}

/** Why saving failed: a message, or the id of the rule that already covers the draft. */
type SaveError = { text: string } | { coveredBy: number };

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
  const headingRef = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const titleId = useId();
  const tooBroadId = useId();

  const problems = draftProblems(rows);
  const complete = isComplete(problems);
  const conditions = complete ? conditionsFromDraft(rows) : null;
  const rulesOn = rules.filter((rule) => rule.enabled).map((rule) => rule.id);
  const count = useDraftAnswer(conditions, countAutoDoneMatches);
  const overlaps = useDraftAnswer(conditions && { id: ruleId, conditions, rulesOn }, askOverlaps);
  const editing = ruleId !== null;
  const overlapping = rules.filter((rule) => overlaps?.includes(rule.id));
  const overlapText = overlapping.length > 0 ? describeAutoDoneOverlap(editing, overlapping.length, draftSubject(rows)) : null;
  // Turning off the rule that covers this one lets it be saved.
  const covering = rules.filter((rule) => rule.enabled && saveError !== null && 'coveredBy' in saveError && rule.id === saveError.coveredBy);
  const coveredText = covering.length > 0 ? describeAutoDoneCovered(editing) : null;
  const errorText = saveError !== null && 'text' in saveError ? saveError.text : null;
  const description = complete ? describeDraft(rows) : null;
  const tooBroad = submitted ? problems.tooBroad : null;
  const spoken = ({ title, next }: ExistingRulesText, named: AutoDoneFilter[]) => [`${title}.`, ...named.map((rule) => `${sentenceText(describeAutoDoneRule(rule.conditions, choices))}.`), next].join(' ');
  useAnnounceOnShow(coveredText ? spoken(coveredText, covering) : errorText);
  useAnnounceOnShow(overlaps === null ? undefined : overlapText && spoken(overlapText, overlapping));

  function rowElement(index: number): HTMLElement | undefined {
    return rowsRef.current?.querySelectorAll<HTMLElement>('li')[index];
  }

  // The heading takes focus, so a screen reader says which form opened and reads on through the conditions already filled in.
  useEffect(() => {
    formRef.current?.scrollIntoView({ block: 'nearest' });
    focusAfterLastInput(headingRef.current, { preventScroll: true });
  }, []);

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
      setSaveError({ text: AUTO_DONE_RULE_SAVE_FAILED });
      return;
    } finally {
      savingRef.current = false;
    }
    if (result.kind === 'alreadyExists') {
      setSaveError({ text: AUTO_DONE_RULE_EXISTS });
    } else if (result.kind === 'coveredBy') {
      setSaveError({ coveredBy: result.ruleId });
    } else {
      onSaved(result.rule);
    }
  }

  return (
    <form ref={formRef} aria-labelledby={headingId} className={styles.form} onSubmit={(event) => void save(event)}>
      <Stack gap="normal">
        <Title level="section" as="h3" id={headingId} ref={headingRef} tabIndex={-1} className={editing ? styles.heading : styles.dividedHeading}>
          {editing ? 'Edit rule' : 'Add rule'}
        </Title>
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
        {coveredText ? <ExistingRulesBanner variant="critical" text={coveredText} rules={covering} choices={choices} /> : overlapText ? <ExistingRulesBanner variant="warning" text={overlapText} rules={overlapping} choices={choices} /> : null}
        <Stack direction="horizontal" align="center" gap="condensed" wrap="wrap">
          <Button type="submit" variant="primary">
            Save rule
          </Button>
          <Button type="button" onClick={onCancel}>
            Cancel
          </Button>
          {errorText ? <InlineMessage variant="critical">{errorText}</InlineMessage> : null}
        </Stack>
      </Stack>
    </form>
  );
}
