import { ActionList, ActionMenu, Checkbox, SegmentedControl, Stack } from '@primer/react';
import type { ListNoun } from '../../inbox/select-items';
import type { StateFilter } from '../../store/view-store';
import { BulkActionBar, type BulkActionKind } from './bulk-action-bar';
import styles from './thread-list-toolbar.module.css';
import { countLabel } from './use-announce-results';

const STATE_OPTIONS: Record<'pr' | 'issue', { value: StateFilter; label: string }[]> = {
  pr: [
    { value: 'all', label: 'All' },
    { value: 'open', label: 'Open' },
    { value: 'merged', label: 'Merged' },
    { value: 'closed', label: 'Closed' },
  ],
  issue: [
    { value: 'all', label: 'All' },
    { value: 'open', label: 'Open' },
    { value: 'completed', label: 'Completed' },
    { value: 'closed', label: 'Closed' },
  ],
};

type ThreadListToolbarProps = {
  unreadOnly: boolean;
  onUnreadOnlyChange: (unreadOnly: boolean) => void;
  /** Set in a Your PRs or Your issues view, which adds a filter by state. */
  authoredSubject: 'pr' | 'issue' | null;
  stateFilter: StateFilter;
  onStateFilterChange: (stateFilter: StateFilter) => void;
  /** Entries the list shows with the current search and filters. `null` while the list is loading. */
  count: number | null;
  selectedCount: number;
  /** Every entry in the view is selected. */
  allSelected: boolean;
  onToggleAll: () => void;
  onBulkAction: (kind: BulkActionKind) => void;
  onBulkOpen: () => void;
  unavailableReason: string | null;
  /** Names what the list holds: items in a Need attention view, threads in every other view. */
  noun: ListNoun;
};

export function ThreadListToolbar({ unreadOnly, onUnreadOnlyChange, authoredSubject, stateFilter, onStateFilterChange, count, selectedCount, allSelected, onToggleAll, onBulkAction, onBulkOpen, unavailableReason, noun }: ThreadListToolbarProps) {
  const hasSelection = selectedCount > 0;
  return (
    <Stack direction="horizontal" align="center" gap="condensed" paddingBlock="condensed" paddingInline="cozy" className={styles.toolbar}>
      <Checkbox aria-label={`Select all ${noun}s`} checked={allSelected} indeterminate={hasSelection && !allSelected} onChange={onToggleAll} />
      <div className={styles.swap}>
        <Stack direction="horizontal" align="center" justify="end" gap="condensed" className={styles.layer} data-visible={!hasSelection} inert={hasSelection} data-testid="view-controls">
          <span className={styles.total}>{count === null ? null : countLabel(count, noun)}</span>
          {authoredSubject !== null ? <StateMenu options={STATE_OPTIONS[authoredSubject]} stateFilter={stateFilter} onStateFilterChange={onStateFilterChange} /> : null}
          <SegmentedControl aria-label={`Filter ${noun}s`} size="small" onChange={(index) => onUnreadOnlyChange(index === 1)}>
            <SegmentedControl.Button selected={!unreadOnly}>All</SegmentedControl.Button>
            <SegmentedControl.Button selected={unreadOnly}>Unread</SegmentedControl.Button>
          </SegmentedControl>
        </Stack>
        <Stack direction="horizontal" align="center" gap="condensed" className={styles.layer} data-visible={hasSelection} inert={!hasSelection} data-testid="bulk-controls">
          <span className={styles.count}>{`${selectedCount} selected`}</span>
          <BulkActionBar onAction={onBulkAction} onOpen={onBulkOpen} unavailableReason={unavailableReason} />
        </Stack>
      </div>
    </Stack>
  );
}

type StateMenuProps = {
  options: { value: StateFilter; label: string }[];
  stateFilter: StateFilter;
  onStateFilterChange: (stateFilter: StateFilter) => void;
};

/** The trigger reads "State" with no filter, and "State: Merged" once one is picked, so the active filter shows without opening the menu. */
function StateMenu({ options, stateFilter, onStateFilterChange }: StateMenuProps) {
  const current = options.find((option) => option.value === stateFilter);
  if (current === undefined) {
    throw new Error(`No state option for ${stateFilter}`);
  }
  return (
    <ActionMenu>
      <ActionMenu.Button size="small">{current.value === 'all' ? 'State' : `State: ${current.label}`}</ActionMenu.Button>
      <ActionMenu.Overlay align="end">
        <ActionList selectionVariant="single" aria-label="State">
          {options.map((option) => (
            <ActionList.Item key={option.value} selected={stateFilter === option.value} onSelect={() => onStateFilterChange(option.value)}>
              {option.label}
            </ActionList.Item>
          ))}
        </ActionList>
      </ActionMenu.Overlay>
    </ActionMenu>
  );
}
