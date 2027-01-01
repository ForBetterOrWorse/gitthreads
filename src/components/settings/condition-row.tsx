import { TrashIcon } from '@primer/octicons-react';
import { IconButton, Stack, Text, VisuallyHidden } from '@primer/react';
import { InlineMessage } from '@primer/react/experimental';
import { useId } from 'react';
import type { AutoDoneFilterChoices } from '../../ipc/bindings/AutoDoneFilterChoices';
import type { AutoDoneFilterOp } from '../../ipc/bindings/AutoDoneFilterOp';
import { ChoiceMenu } from '../choice-menu';
import { activityOptions, emptyRow, FIELD_NAMES, isRequired, statusDescriptions, statusOptions, type DraftField, type DraftRow } from './auto-done-draft';
import styles from './condition-row.module.css';
import { ValuePicker } from './value-picker';

const OPTIONAL_FIELDS: DraftField[] = ['label', 'except-author', 'repository', 'status', 'activity'];

const OPERATORS: { value: AutoDoneFilterOp; label: string }[] = [
  { value: 'any', label: 'is any of' },
  { value: 'none', label: 'is none of' },
];

const PLURALS: Record<DraftField, string> = { author: 'authors', 'except-author': 'authors', label: 'labels', repository: 'repositories', type: 'types', status: 'statuses', activity: 'activity' };

type ConditionRowProps = {
  row: DraftRow;
  /** Every row, to leave out the fields the others use, tell apart two rows with one name, and fit the statuses and activities to the types. */
  rows: DraftRow[];
  choices: AutoDoneFilterChoices;
  error: string | undefined;
  onChange: (row: DraftRow) => void;
  onRemove: () => void;
};

export function ConditionRow({ row, rows, choices, error, onChange, onRemove }: ConditionRowProps) {
  const errorId = useId();
  const position = rows.findIndex((other) => other.key === row.key) + 1;
  const repeated = rows.filter((other) => FIELD_NAMES[other.field] === FIELD_NAMES[row.field]).length > 1;
  const fieldName = FIELD_NAMES[row.field].toLowerCase();
  const required = isRequired(row.field);
  const negatable = row.field === 'label' || row.field === 'repository' || row.field === 'activity';

  return (
    <li className={styles.row}>
      <Stack gap="condensed">
        <Stack direction="horizontal" align="start" gap="condensed">
          <Stack.Item grow className={styles.shrinkable}>
            <Stack direction="horizontal" align="start" gap="condensed" wrap="wrap">
              {required ? (
                <Text size="medium" weight="semibold" className={styles.fieldText}>
                  {FIELD_NAMES[row.field]}
                  <span aria-hidden="true"> *</span>
                  <VisuallyHidden> (required)</VisuallyHidden>
                </Text>
              ) : (
                <Stack.Item className={styles.field}>
                  <ChoiceMenu
                    label={`Field for condition ${position}`}
                    value={row.field}
                    options={OPTIONAL_FIELDS.filter((field) => field === row.field || field === 'label' || !rows.some((other) => other.field === field)).map((field) => ({ value: field, label: FIELD_NAMES[field] }))}
                    size="small"
                    block
                    onChange={(field) => {
                      // Choosing the current field again keeps its values.
                      if (field !== row.field) {
                        onChange(emptyRow(row.key, field));
                      }
                    }}
                  />
                </Stack.Item>
              )}
              {negatable ? (
                <Stack.Item className={styles.operator}>
                  <ChoiceMenu label={`Operator for condition ${position}`} value={row.op} options={OPERATORS} size="small" block onChange={(op) => onChange({ ...row, op })} />
                </Stack.Item>
              ) : (
                <Text size="medium" className={styles.operatorText}>
                  {OPERATORS.find(({ value }) => value === row.op)?.label}
                </Text>
              )}
              <Stack.Item grow className={styles.values}>
                <ValuePicker
                  field={row.field}
                  label={`${FIELD_NAMES[row.field]}${required ? ' (required)' : ''}${repeated ? `, condition ${position}` : ''}`}
                  title={`Choose ${PLURALS[row.field]}`}
                  describedBy={error ? errorId : undefined}
                  values={row.values}
                  statuses={statusOptions(rows)}
                  statusDescriptions={statusDescriptions(rows)}
                  activities={activityOptions(rows)}
                  choices={choices}
                  onChange={(values) => onChange({ ...row, values })}
                />
              </Stack.Item>
            </Stack>
          </Stack.Item>
          <Stack.Item shrink={false} className={styles.remove}>
            {required ? null : <IconButton type="button" icon={TrashIcon} aria-label={`Remove ${fieldName} condition${repeated ? ` ${position}` : ''}`} variant="invisible" size="small" onClick={onRemove} />}
          </Stack.Item>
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
