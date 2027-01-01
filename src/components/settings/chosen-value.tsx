import { IssueLabel } from '@primer/react/experimental';
import type { ValueField } from './auto-done-sentence';
import styles from './chosen-value.module.css';

/** One color per field, so a rule's parts are easy to tell apart. The words around a value still name its field. */
const COLORS = { type: 'teal', status: 'orange', label: 'blue', repository: 'lime', author: 'purple', activity: 'olive' } as const satisfies Record<ValueField, string>;

/** A value the user chose for an Auto-done rule, drawn as GitHub draws a label. It looks the same in the rule form and in a rule's sentence. */
export function ChosenValue({ field, children }: { field: ValueField; children: string }) {
  return (
    <IssueLabel variant={COLORS[field]} className={styles.value}>
      {children}
    </IssueLabel>
  );
}
