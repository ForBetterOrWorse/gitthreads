import { Checkbox, Stack } from '@primer/react';
import { useId } from 'react';
import type { ListNoun } from '../../inbox/select-items';
import { BulkActionBar, type BulkActionKind } from './bulk-action-bar';
import { DeleteMergedBranchesButton, DeleteMergedBranchesResult } from './delete-merged-branches';
import styles from './thread-list-toolbar.module.css';
import { countLabel } from './use-announce-results';
import type { DeleteMergedBranches } from './use-delete-merged-branches';

type ThreadListToolbarProps = {
  /** Entries the list shows with the current search and filters. `null` while the list is loading. */
  count: number | null;
  selectedCount: number;
  /** Every entry in the view is selected. */
  allSelected: boolean;
  onToggleAll: () => void;
  onBulkAction: (kind: BulkActionKind) => void;
  onBulkOpen: () => void;
  /** Why GitHub is unavailable (offline or a rate limit), or `null`. The bulk actions that need GitHub follow it. */
  unavailableReason: string | null;
  /** Names what the list holds: items in a Need attention view, threads in every other view. */
  noun: ListNoun;
  /** The Delete merged branches action. It shows only in the Your PRs view. */
  mergedBranches: DeleteMergedBranches;
};

export function ThreadListToolbar({ count, selectedCount, allSelected, onToggleAll, onBulkAction, onBulkOpen, unavailableReason, noun, mergedBranches }: ThreadListToolbarProps) {
  const hasSelection = selectedCount > 0;
  const reasonId = useId();
  return (
    <>
      <Stack direction="horizontal" align="center" gap="condensed" paddingBlock="condensed" paddingInline="cozy" className={styles.toolbar}>
        <Checkbox aria-label={`Select all ${noun}s`} checked={allSelected} indeterminate={hasSelection && !allSelected} onChange={onToggleAll} />
        <div className={styles.swap}>
          <Stack direction="horizontal" align="center" justify="end" gap="condensed" className={styles.layer} data-visible={!hasSelection} inert={hasSelection} data-testid="view-controls">
            <span className={styles.total}>{count === null ? null : countLabel(count, noun)}</span>
            <DeleteMergedBranchesButton action={mergedBranches} reasonId={reasonId} />
          </Stack>
          <Stack direction="horizontal" align="center" gap="condensed" className={styles.layer} data-visible={hasSelection} inert={!hasSelection} data-testid="bulk-controls">
            <span className={styles.count}>{`${selectedCount} selected`}</span>
            <BulkActionBar onAction={onBulkAction} onOpen={onBulkOpen} unavailableReason={unavailableReason} />
          </Stack>
        </div>
      </Stack>
      <DeleteMergedBranchesResult action={mergedBranches} reasonId={reasonId} />
    </>
  );
}
