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
import { countAutoDoneMatches, saveAutoDoneRule } from '../../ipc/commands';
import { AUTO_DONE_RULE_EXISTS, AUTO_DONE_RULE_SAVE_FAILED } from '../feedback/github-errors';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { conditionsFromDraft, describeDraft, describeMatches, draftProblems, emptyRow, isComplete, type DraftRow } from './auto-done-draft';
import styles from './auto-done-form.module.css';
import { ConditionRow } from './condition-row';
import { TitledBox } from './titled-box';

/** How many threads the conditions match, or `null` while unknown. An answer for earlier conditions is dropped. */
function useMatchCount(conditions: AutoDoneFilterConditions | null): number | null {
  const key = conditions === null ? null : JSON.stringify(conditions);
  const [answer, setAnswer] = useState<{ key: string; count: number } | null>(null);

  useEffect(() => {
    if (key === null) {
      return;
    }
    let current = true;
    countAutoDoneMatches(JSON.parse(key) as AutoDoneFilterConditions).then(
      (count) => {
        if (current) {
          setAnswer({ key, count });
        }
      },
      // The rule can be saved without the count, so a failed count only leaves its line out.
      () => undefined
    );
    return () => {
      current = false;
    };
  }, [key]);

  return answer !== null && answer.key === key ? answer.count : null;
}

type AutoDoneFormProps = {
  /** The rule being edited, or `null` for a new one. */
  ruleId: number | null;
  initialRows: DraftRow[];
  choices: AutoDoneFilterChoices;
  onSaved: (rule: AutoDoneFilter) => void;
  onCancel: () => void;
};

export function AutoDoneForm({ ruleId, initialRows, choices, onSaved, onCancel }: AutoDoneFormProps) {
  const [rows, setRows] = useState(initialRows);
  const [submitted, setSubmitted] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [addedKey, setAddedKey] = useState<number | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const savingRef = useRef(false);
  const titleId = useId();
  const tooBroadId = useId();

  const problems = draftProblems(rows);
  const complete = isComplete(problems);
  const count = useMatchCount(complete ? conditionsFromDraft(rows) : null);
  const description = complete ? describeDraft(rows) : null;
  const tooBroad = submitted ? problems.tooBroad : null;
  useAnnounceOnShow(saveError);

  function rowElement(index: number): HTMLElement | undefined {
    return formRef.current?.querySelectorAll<HTMLElement>('li')[index];
  }

  // A frame later, so the Enter that opened the form from a menu can't also press the button that takes focus.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const empty = initialRows.findIndex((row) => row.values.length === 0);
      focusAfterLastInput(rowElement(Math.max(empty, 0))?.querySelector<HTMLElement>('[data-choose]'));
    });
    return () => cancelAnimationFrame(frame);
  }, [initialRows]);

  useEffect(() => {
    if (addedKey !== null) {
      focusAfterLastInput(rowElement(rows.findIndex((row) => row.key === addedKey))?.querySelector<HTMLElement>('select'));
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
    const next = rowElement(index + 1)?.querySelector<HTMLElement>('select, button');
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
      setSaveError(AUTO_DONE_RULE_SAVE_FAILED);
      return;
    } finally {
      savingRef.current = false;
    }
    if (result.kind === 'alreadyExists') {
      setSaveError(AUTO_DONE_RULE_EXISTS);
    } else {
      onSaved(result.rule);
    }
  }

  return (
    <form ref={formRef} aria-label={ruleId === null ? 'Add rule' : 'Edit rule'} onSubmit={(event) => void save(event)}>
      <Stack gap="normal">
        <TitledBox
          title="Mark as done when all of these match"
          titleId={titleId}
          action={
            <Button type="button" size="small" leadingVisual={PlusIcon} aria-describedby={tooBroad ? tooBroadId : undefined} data-add-condition onClick={addRow}>
              Add condition
            </Button>
          }
        >
          <ul aria-labelledby={titleId} className={styles.rows}>
            {rows.map((row, index) => (
              <ConditionRow
                key={row.key}
                row={row}
                rows={rows}
                choices={choices}
                error={submitted ? problems.rows.get(row.key) : undefined}
                onChange={(next) => change(rows.map((other) => (other.key === next.key ? next : other)))}
                onRemove={() => removeRow(index)}
              />
            ))}
          </ul>
        </TitledBox>
        {tooBroad ? (
          <InlineMessage id={tooBroadId} variant="critical">
            {tooBroad}
          </InlineMessage>
        ) : null}
        {description ? (
          <Stack gap="condensed">
            <Text as="p" size="medium" className={styles.line}>
              {description.effect}
            </Text>
            <Text as="p" size="medium" className={styles.line}>
              {description.stillShown}
            </Text>
            {count === null ? null : (
              <Text as="p" size="medium" className={styles.line}>
                {describeMatches(rows, count)}
              </Text>
            )}
          </Stack>
        ) : null}
        <Stack direction="horizontal" align="center" gap="condensed" wrap="wrap">
          <Button type="button" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" variant="primary">
            Save rule
          </Button>
          {saveError ? <InlineMessage variant="critical">{saveError}</InlineMessage> : null}
        </Stack>
      </Stack>
    </form>
  );
}
