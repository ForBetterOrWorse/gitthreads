import { TrashIcon } from '@primer/octicons-react';
import { IconButton, Select, Stack, Text, Token, VisuallyHidden } from '@primer/react';
import { InlineMessage } from '@primer/react/experimental';
import { useId, useRef } from 'react';
import { focusAfterLastInput } from '../../hooks/focus-pane';
import type { AutoDoneFilterChoices } from '../../ipc/bindings/AutoDoneFilterChoices';
import type { AutoDoneFilterOp } from '../../ipc/bindings/AutoDoneFilterOp';
import { emptyRow, FIELD_NAMES, isRequired, statusOptions, type DraftField, type DraftRow } from './auto-done-draft';
import styles from './condition-row.module.css';
import { ValuePicker, valueName } from './value-picker';

const OPTIONAL_FIELDS: DraftField[] = ['label', 'except-author', 'repository', 'status'];

const PLURALS: Record<DraftField, string> = { author: 'authors', 'except-author': 'excluded authors', label: 'labels', repository: 'repositories', type: 'types', status: 'statuses' };

type ConditionRowProps = {
  row: DraftRow;
  /** Every row, to leave out the fields the others use, tell apart two rows of one field, and fit the statuses to the types. */
  rows: DraftRow[];
  choices: AutoDoneFilterChoices;
  error: string | undefined;
  onChange: (row: DraftRow) => void;
  onRemove: () => void;
};

export function ConditionRow({ row, rows, choices, error, onChange, onRemove }: ConditionRowProps) {
  const errorId = useId();
  const rowRef = useRef<HTMLLIElement>(null);
  const position = rows.findIndex((other) => other.key === row.key) + 1;
  const repeated = rows.filter((other) => other.field === row.field).length > 1;
  const fieldName = FIELD_NAMES[row.field].toLowerCase();
  const chooseName = `Choose ${PLURALS[row.field]}${repeated ? ` for condition ${position}` : ''}`;
  const required = isRequired(row.field);
  const negatable = row.field === 'label' || row.field === 'repository';

  // The neighbor takes focus before the token leaves, because it stays in the page.
  function removeValue(id: string) {
    const buttons = [...(rowRef.current?.querySelectorAll<HTMLElement>('[data-token] button') ?? [])];
    const index = row.values.indexOf(id);
    focusAfterLastInput(buttons[index + 1] ?? buttons[index - 1] ?? rowRef.current?.querySelector<HTMLElement>('[data-choose]'));
    onChange({ ...row, values: row.values.filter((value) => value !== id) });
  }

  return (
    <li ref={rowRef} className={styles.row}>
      <Stack gap="condensed">
        <Stack direction="horizontal" align="start" gap="condensed">
          <Stack.Item grow className={styles.shrinkable}>
            <Stack direction="horizontal" align="center" gap="condensed" wrap="wrap">
              {required ? (
                <Text size="medium" weight="semibold" className={styles.field}>
                  {FIELD_NAMES[row.field]}
                  <span aria-hidden="true"> *</span>
                  <VisuallyHidden> (required)</VisuallyHidden>
                </Text>
              ) : (
                <Select size="small" className={styles.field} aria-label={`Field for condition ${position}`} value={row.field} onChange={(event) => onChange(emptyRow(row.key, event.target.value as DraftField))}>
                  {OPTIONAL_FIELDS.filter((field) => field === row.field || field === 'label' || !rows.some((other) => other.field === field)).map((field) => (
                    <Select.Option key={field} value={field}>
                      {FIELD_NAMES[field]}
                    </Select.Option>
                  ))}
                </Select>
              )}
              {negatable ? (
                <Select size="small" className={styles.operator} aria-label={`Operator for condition ${position}`} value={row.op} onChange={(event) => onChange({ ...row, op: event.target.value as AutoDoneFilterOp })}>
                  <Select.Option value="any">is any of</Select.Option>
                  <Select.Option value="none">is none of</Select.Option>
                </Select>
              ) : (
                <Text size="medium" className={styles.operator}>
                  is any of
                </Text>
              )}
              <Stack.Item grow className={styles.values}>
                <Stack direction="horizontal" align="center" gap="condensed" wrap="wrap">
                  {row.values.map((id) => {
                    const name = valueName(row.field, id, choices);
                    return (
                      <Token
                        key={id}
                        size="large"
                        className={styles.token}
                        text={name}
                        data-token
                        // Primer names every remove button "Remove token" and takes no other name for it.
                        ref={(token: HTMLElement | null) => token?.querySelector('button')?.setAttribute('aria-label', `Remove ${name}`)}
                        onRemove={() => removeValue(id)}
                      />
                    );
                  })}
                  <ValuePicker field={row.field} name={chooseName} describedBy={error ? errorId : undefined} values={row.values} statuses={statusOptions(rows)} choices={choices} onChange={(values) => onChange({ ...row, values })} />
                </Stack>
              </Stack.Item>
            </Stack>
          </Stack.Item>
          {required ? null : (
            <Stack.Item shrink={false}>
              <IconButton type="button" icon={TrashIcon} aria-label={`Remove ${fieldName} condition${repeated ? ` ${position}` : ''}`} variant="invisible" size="small" onClick={onRemove} />
            </Stack.Item>
          )}
        </Stack>
        {error ? (
          <InlineMessage id={errorId} variant="critical">
            {error}
          </InlineMessage>
        ) : null}
      </Stack>
    </li>
  );
}
