import { Button, Stack } from '@primer/react';
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual';
import { Blankslate, SkeletonText } from '@primer/react/experimental';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties } from 'react';
import { openItemsOnGithub } from '../conversation/open-on-github';
import { ATTENTION_LABELS } from '../../inbox/build-nav-tree';
import { focusWithRing } from '../../hooks/focus-pane';
import { HiddenHeading } from '../hidden-heading';
import { useGithubUnavailableReason } from '../../hooks/use-rate-limit-hold';
import { runTriageAction } from '../../inbox/run-triage-action';
import { sectionStarts } from '../../inbox/date-sections';
import { listNoun, selectItems, showsRepoName, type ListNoun } from '../../inbox/select-items';
import { applyPending, useInboxStore, type TriageKind } from '../../store/inbox-store';
import { useSyncStore } from '../../store/sync-store';
import { NO_FILTERS, useViewStore, type NavKey } from '../../store/view-store';
import styles from './thread-list.module.css';
import { BulkActionBar, type BulkActionKind } from './bulk-action-bar';
import { FilterMenu, inboxFilterGroups } from './filter-menu';
import { SearchBox } from './search-box';
import { HEADER_HEIGHT, SectionHeader } from './section-header';
import { ThreadListToolbar } from './thread-list-toolbar';
import { DeleteMergedBranchesButton } from './delete-merged-branches';
import { deletableYourPrs, useDeleteMergedBranches } from './use-delete-merged-branches';
import { ROW_HEIGHT, ThreadRow } from './thread-row';
import { useAnnounceResults } from './use-announce-results';
import { useListNavigation } from './use-list-navigation';
import { useRowMotion } from './use-row-motion';
import { useStartOfToday } from './use-start-of-today';

const OVERSCAN = 8;
const SKELETON_ROWS = 6;

function viewName(nav: NavKey): string {
  switch (nav.kind) {
    case 'inbox':
      return 'Inbox';
    case 'attention':
      return nav.category ? ATTENTION_LABELS[nav.category] : 'Need attention';
    case 'bookmarked':
      return 'Bookmarked';
    case 'authored':
      return nav.subject === 'pr' ? 'Your PRs' : 'Your issues';
    case 'repo':
      return nav.repo;
  }
}

function emptyHeading(nav: NavKey, noun: ListNoun): string {
  if (nav.kind === 'attention' && !nav.category) {
    return 'Nothing needs your attention';
  }
  if (nav.kind === 'bookmarked') {
    return 'No bookmarked threads';
  }
  return `No ${noun}s in ${viewName(nav)}`;
}

type EmptyListProps = { heading: string; action?: { label: string; onClick: () => void } };

/** A way out of an empty list is never the action the view exists for, so it is a plain button, not `Blankslate.PrimaryAction`. */
export function EmptyList({ heading, action }: EmptyListProps) {
  return (
    <Stack justify="center" gap="none" className={styles.empty}>
      <Blankslate size="small">
        <Blankslate.Heading as="h3">{heading}</Blankslate.Heading>
        {action ? (
          <Button size="small" onClick={action.onClick} className={styles.action}>
            {action.label}
          </Button>
        ) : null}
      </Blankslate>
    </Stack>
  );
}

export function ThreadList() {
  const threads = useInboxStore((state) => state.threads);
  const pending = useInboxStore((state) => state.pending);
  const nav = useViewStore((state) => state.nav);
  const filters = useViewStore((state) => state.filters);
  const query = useViewStore((state) => state.query);
  const scope = useViewStore((state) => state.scope);
  const focusedId = useViewStore((state) => state.focusedId);
  const openId = useViewStore((state) => state.openId);
  const selection = useViewStore((state) => state.selection);
  const unavailableReason = useGithubUnavailableReason();
  const firstSync = useSyncStore((state) => state.syncStatus?.state === 'syncing' && state.syncStatus.lastUpdatedAt === null);

  const visible = useMemo(() => applyPending(threads, pending), [threads, pending]);
  const items = useMemo(() => selectItems(visible, { nav, filters, query, scope }), [visible, nav, filters, query, scope]);
  const ids = useMemo(() => items.map((item) => item.key), [items]);
  const today = useStartOfToday();
  const headers = useMemo(() => sectionStarts(items, new Date(today)), [items, today]);
  // Each row's top in pixels. A row that opens a section sits below its header.
  const rowOffsets = useMemo(() => {
    const offsets = new Map<string, number>();
    let top = 0;
    items.forEach((item, index) => {
      top += headers[index] === null ? 0 : HEADER_HEIGHT;
      offsets.set(item.key, top);
      top += ROW_HEIGHT;
    });
    return offsets;
  }, [items, headers]);
  const noun = listNoun(nav, scope, query);
  const inYourPrs = nav.kind === 'authored' && nav.subject === 'pr';
  const mergedBranches = useDeleteMergedBranches(inYourPrs ? deletableYourPrs(items.map((item) => item.thread)) : [], inYourPrs);
  const focusedIndex = focusedId === null ? -1 : ids.indexOf(focusedId);
  const showRepoName = showsRepoName(nav, scope, query);
  const showCategory = nav.kind === 'inbox' || (nav.kind === 'attention' && nav.category === undefined);
  const { exiting, entering, sliding } = useRowMotion(items, rowOffsets, JSON.stringify([nav, filters, query, scope]));

  const scrollerRef = useRef<HTMLDivElement>(null);
  const previousIds = useRef<string[]>([]);
  const previousOffsets = useRef(new Map<string, number>());

  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = defaultRangeExtractor(range);
      if (focusedIndex >= 0 && !indexes.includes(focusedIndex)) {
        indexes.push(focusedIndex);
        indexes.sort((a, b) => a - b);
      }
      return indexes;
    },
    [focusedIndex]
  );

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollerRef.current,
    // A virtual item is a row plus the header above it, if any, so indexes stay item indexes.
    estimateSize: (index) => ROW_HEIGHT + (headers[index] === null ? 0 : HEADER_HEIGHT),
    getItemKey: (index) => ids[index],
    overscan: OVERSCAN,
    rangeExtractor,
  });

  const { handleKeyDown, handleToggleSelect, handleToggleAll, allSelected, countInView, registerRow, tabbableId, tabbableRow, focusRowAfterRender } = useListNavigation({
    ids,
    virtualizer,
    focusedId,
    setFocusedId: useViewStore.getState().setFocusedId,
    setOpenId: useViewStore.getState().setOpenId,
    selection,
    setSelection: useViewStore.getState().setSelection,
  });

  // The virtualizer caches item sizes by count and key, so a header that appears or moves while both stay
  // the same (a sync that changes the newest item, or midnight) needs a new measurement.
  useLayoutEffect(() => {
    virtualizer.measure();
  }, [virtualizer, headers]);

  // Rows and headers above the viewport change the list's height. Shift the scroll offset by the same amount
  // so the focused row (or, without focus, the first visible row) stays where it was. At the top, new rows show.
  useLayoutEffect(() => {
    const previous = previousIds.current;
    const before = previousOffsets.current;
    previousIds.current = ids;
    previousOffsets.current = rowOffsets;
    moveFocusOffRemovedRow(previous);
    const offset = virtualizer.scrollOffset ?? 0;
    if (offset <= 0 || previous.length === 0) {
      return;
    }
    const anchor = focusedId !== null && previous.includes(focusedId) ? focusedId : previous.find((id) => (before.get(id) ?? 0) + ROW_HEIGHT > offset);
    const from = anchor === undefined ? undefined : before.get(anchor);
    const to = anchor === undefined ? undefined : rowOffsets.get(anchor);
    if (from !== undefined && to !== undefined && to !== from) {
      virtualizer.scrollToOffset(offset + to - from);
    }
    // Runs only when the layout changes, not when focus moves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowOffsets]);

  // When the focused row leaves the view, focus goes to the row after it, or before it when it was last.
  function moveFocusOffRemovedRow(previous: string[]) {
    const view = useViewStore.getState();
    const removedId = view.focusedId;
    if (removedId === null || ids.includes(removedId) || !exiting.some((row) => row.item.key === removedId)) {
      return;
    }
    const position = previous.indexOf(removedId);
    const remaining = new Set(ids);
    const target =
      previous.slice(position + 1).find((id) => remaining.has(id)) ??
      previous
        .slice(0, position)
        .reverse()
        .find((id) => remaining.has(id)) ??
      null;
    view.setFocusedId(target);
    const focusLost = document.activeElement === null || document.activeElement === document.body;
    if (!focusLost) {
      return;
    }
    if (target === null) {
      focusWithRing(document.getElementById('thread-list'));
    } else {
      focusRowAfterRender();
    }
  }

  useEffect(() => {
    virtualizer.scrollToOffset(0);
    // A different view starts at the top.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav, filters]);

  function handleBulkAction(kind: BulkActionKind) {
    const { selection: selected } = useViewStore.getState();
    runTriageAction(
      kind,
      ids.filter((id) => selected.has(id))
    );
  }

  function handleBulkOpen() {
    const { selection: selected } = useViewStore.getState();
    openItemsOnGithub(ids.filter((id) => selected.has(id)));
  }

  function handleRowAction(kind: TriageKind, id: string) {
    runTriageAction(kind, [id]);
  }

  function focusList() {
    focusWithRing(tabbableRow() ?? document.getElementById('thread-list'));
  }

  const filterGroups = useMemo(() => inboxFilterGroups(nav.kind === 'authored' ? nav.subject : null), [nav]);
  const showSkeleton = firstSync && threads.length === 0;
  const count = showSkeleton ? null : items.length;
  useAnnounceResults(count, noun, { nav, query, scope, filters });

  function renderBody() {
    if (showSkeleton) {
      return (
        <div className={styles.skeleton} aria-busy="true" aria-label={`Loading ${noun}s`} role="status">
          {Array.from({ length: SKELETON_ROWS }, (_, index) => (
            <SkeletonText key={index} lines={2} />
          ))}
        </div>
      );
    }
    if (items.length === 0) {
      const view = useViewStore.getState();
      const narrowsByKind = filters.types.length > 0 || filters.statuses.length > 0;
      if (narrowsByKind && selectItems(visible, { nav, filters: NO_FILTERS, query, scope }).length > 0) {
        // The read state stays, as when the user opens another list, so clearing a type keeps an Unread reader in Unread.
        return <EmptyList heading={`No ${noun}s match the filters`} action={{ label: 'Clear filters', onClick: () => view.setFilters({ ...NO_FILTERS, readStates: filters.readStates }) }} />;
      }
      if (query.trim() !== '') {
        return scope === 'view' ? (
          <EmptyList heading={`No ${noun}s match "${query.trim()}" in this list`} action={{ label: 'Search all repositories', onClick: () => view.setScope('all') }} />
        ) : (
          <EmptyList heading={`No ${noun}s match "${query.trim()}" in all repositories`} />
        );
      }
      // Read and Unread together show every entry, so only one of them alone can empty the list.
      const allReadStates = { ...filters, readStates: [] };
      if (filters.readStates.length === 1 && selectItems(visible, { nav, filters: allReadStates, query, scope }).length > 0) {
        return <EmptyList heading={`No ${filters.readStates[0]} ${noun}s`} action={{ label: 'Show all', onClick: () => view.setFilters(allReadStates) }} />;
      }
      return <EmptyList heading={emptyHeading(nav, noun)} />;
    }
    const windowStart = virtualizer.scrollOffset ?? 0;
    const windowEnd = windowStart + (virtualizer.scrollRect?.height ?? 0);
    const listSize = { '--list-size': `${virtualizer.getTotalSize()}px` } as CSSProperties;
    return (
      <div className={styles.grid} role="grid" aria-label={noun === 'item' ? 'Items' : 'Threads'} aria-multiselectable="true" aria-rowcount={items.length} style={listSize}>
        {virtualizer.getVirtualItems().map((virtualItem) => {
          const item = items[virtualItem.index];
          const section = headers[virtualItem.index];
          return (
            <Fragment key={virtualItem.key}>
              {section === null ? null : <SectionHeader section={section} offset={virtualItem.start} sliding={sliding} />}
              <ThreadRow
                item={item}
                index={virtualItem.index}
                offset={virtualItem.start + (section === null ? 0 : HEADER_HEIGHT)}
                showRepoName={showRepoName}
                showCategory={showCategory}
                open={item.key === openId}
                tabbable={item.key === tabbableId}
                selected={selection.has(item.key)}
                onToggleSelect={handleToggleSelect}
                registerRow={registerRow}
                onKeyDown={handleKeyDown}
                sliding={sliding}
                entering={entering.has(item.key)}
                unavailableReason={unavailableReason}
                onAction={handleRowAction}
                onOpen={(id) => useViewStore.getState().setOpenId(id)}
                onFocusRow={(id) => {
                  if (useViewStore.getState().focusedId !== id) {
                    useViewStore.getState().setFocusedId(id);
                  }
                }}
              />
            </Fragment>
          );
        })}
        {exiting
          .filter((row) => row.offset + ROW_HEIGHT > windowStart && row.offset < windowEnd)
          .map((row) => (
            <ThreadRow
              key={`exiting-${row.item.key}`}
              item={row.item}
              index={0}
              offset={row.offset}
              showRepoName={showRepoName}
              showCategory={showCategory}
              open={false}
              tabbable={false}
              selected={false}
              exiting
              unavailableReason={unavailableReason}
              onToggleSelect={handleToggleSelect}
              registerRow={registerRow}
              onKeyDown={handleKeyDown}
              onOpen={() => undefined}
              onFocusRow={() => undefined}
              onAction={handleRowAction}
            />
          ))}
      </div>
    );
  }

  return (
    <div className={styles.list}>
      <HiddenHeading level="h2">{`${noun === 'item' ? 'Items' : 'Threads'} in ${scope === 'all' && query.trim() !== '' ? 'all repositories' : viewName(nav)}`}</HiddenHeading>
      <SearchBox
        value={query}
        onChange={(value) => useViewStore.getState().setQuery(value)}
        placeholder="Search titles and numbers"
        scope={{ value: scope, onChange: (value) => useViewStore.getState().setScope(value) }}
        onExit={focusList}
        trailing={<FilterMenu groups={filterGroups} selection={filters} onSelectionChange={(value) => useViewStore.getState().setFilters(value)} />}
      />
      <ThreadListToolbar
        count={count}
        selectedCount={countInView(selection)}
        allSelected={allSelected}
        onToggleAll={handleToggleAll}
        noun={noun}
        viewActions={<DeleteMergedBranchesButton action={mergedBranches} />}
        bulkActions={<BulkActionBar onAction={handleBulkAction} onOpen={handleBulkOpen} unavailableReason={unavailableReason} />}
      />
      <div ref={scrollerRef} className={styles.scroller} data-testid="thread-list-scroller">
        {renderBody()}
      </div>
    </div>
  );
}
