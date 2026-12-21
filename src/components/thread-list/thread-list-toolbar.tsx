import { Checkbox, Stack } from '@primer/react';
import type { ReactNode } from 'react';
import styles from './thread-list-toolbar.module.css';

/** The list's total needs no visible count here: the grid exposes its row count to screen readers, and a search or filter announces the new total. */
type ThreadListToolbarProps = {
  selectedCount: number;
  /** Every entry in the view is selected. */
  allSelected: boolean;
  onToggleAll: () => void;
  /** Names what the list holds, such as "thread". */
  noun: string;
  /** Controls for the whole list, shown while nothing is selected. */
  viewActions?: ReactNode;
  /** The actions on the selection. They replace the view actions while something is selected. */
  bulkActions: ReactNode;
};

export function ThreadListToolbar({ selectedCount, allSelected, onToggleAll, noun, viewActions, bulkActions }: ThreadListToolbarProps) {
  const hasSelection = selectedCount > 0;
  return (
    <>
      <Stack direction="horizontal" align="center" gap="condensed" paddingBlock="condensed" paddingInline="cozy" className={styles.toolbar}>
        <Checkbox aria-label={`Select all ${noun}s`} checked={allSelected} indeterminate={hasSelection && !allSelected} onChange={onToggleAll} />
        <div className={styles.swap}>
          <Stack direction="horizontal" align="center" justify="end" gap="condensed" className={styles.layer} data-visible={!hasSelection} inert={hasSelection} data-testid="view-controls">
            {viewActions}
          </Stack>
          <Stack direction="horizontal" align="center" gap="condensed" className={styles.layer} data-visible={hasSelection} inert={!hasSelection} data-testid="bulk-controls">
            <span className={styles.count}>{`${selectedCount} selected`}</span>
            {bulkActions}
          </Stack>
        </div>
      </Stack>
    </>
  );
}
