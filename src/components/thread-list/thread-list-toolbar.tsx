import { Checkbox, Stack } from '@primer/react';
import type { ReactNode } from 'react';
import styles from './thread-list-toolbar.module.css';
import { countLabel } from './use-announce-results';

type ThreadListToolbarProps = {
  /** Entries the list shows with the current search and filters. `null` while the list is loading. */
  count: number | null;
  selectedCount: number;
  /** Every entry in the view is selected. */
  allSelected: boolean;
  onToggleAll: () => void;
  /** Names what the list holds, such as "thread". */
  noun: string;
  /** Controls beside the count while nothing is selected. */
  viewActions?: ReactNode;
  /** The actions on the selection. They replace the count while something is selected. */
  bulkActions: ReactNode;
};

export function ThreadListToolbar({ count, selectedCount, allSelected, onToggleAll, noun, viewActions, bulkActions }: ThreadListToolbarProps) {
  const hasSelection = selectedCount > 0;
  return (
    <>
      <Stack direction="horizontal" align="center" gap="condensed" paddingBlock="condensed" paddingInline="cozy" className={styles.toolbar}>
        <Checkbox aria-label={`Select all ${noun}s`} checked={allSelected} indeterminate={hasSelection && !allSelected} onChange={onToggleAll} />
        <div className={styles.swap}>
          <Stack direction="horizontal" align="center" justify="end" gap="condensed" className={styles.layer} data-visible={!hasSelection} inert={hasSelection} data-testid="view-controls">
            <span className={styles.total}>{count === null ? null : countLabel(count, noun)}</span>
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
