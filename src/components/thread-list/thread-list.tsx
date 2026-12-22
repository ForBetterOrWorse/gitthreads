import { SkeletonText } from '@primer/react/experimental';
import { useLayoutEffect, useMemo, useRef } from 'react';
import { openItemsOnGithub } from '../conversation/open-on-github';
import { ATTENTION_LABELS } from '../../inbox/build-nav-tree';
import { focusAfterLastInput, focusOpenedContent, focusWithRing, type OpenInput } from '../../hooks/focus-pane';
import { HiddenHeading } from '../hidden-heading';
import { useGithubUnavailableReason } from '../../hooks/use-rate-limit-hold';
import { runTriageAction } from '../../inbox/run-triage-action';
import { sectionStarts } from '../../inbox/date-sections';
import { isTeamList, listNoun, selectItems, showsRepoName, teamsInList, type ListNoun } from '../../inbox/select-items';
import { applyPending, useInboxStore, type TriageKind } from '../../store/inbox-store';
import { selectLoadingInbox, useSyncStore } from '../../store/sync-store';
import { NO_FILTERS, useViewStore, type NavKey } from '../../store/view-store';
import styles from './thread-list.module.css';
import { BulkActionBar, type BulkActionKind } from './bulk-action-bar';
import { FilterMenu, inboxFilterGroups } from './filter-menu';
import { SearchBox } from './search-box';
import { SectionedGrid } from './sectioned-grid';
import { HEADER_HEIGHT } from './section-header';
import { ThreadListToolbar } from './thread-list-toolbar';
import { DeleteMergedBranchesButton } from './delete-merged-branches';
import { deletableYourPrs, useDeleteMergedBranches } from './use-delete-merged-branches';
import { EmptyList } from './empty-list';
import { rowHeight } from './list-metrics';
import { ThreadRow } from './thread-row';
import { useAnnounceResults } from './use-announce-results';
import { useListNavigation } from './use-list-navigation';
import { useRowMotion } from './use-row-motion';
import { useSectionedVirtualizer } from './use-sectioned-virtualizer';
import { useStartOfToday } from './use-start-of-today';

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

function open(id: string, input: OpenInput) {
  const view = useViewStore.getState();
  view.setOpenId(id);
  view.setFocusedId(id);
  focusOpenedContent(input);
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
  const firstSync = useSyncStore(selectLoadingInbox);

  const visible = useMemo(() => applyPending(threads, pending), [threads, pending]);
  const items = useMemo(() => selectItems(visible, { nav, filters, query, scope }), [visible, nav, filters, query, scope]);
  const ids = useMemo(() => items.map((item) => item.key), [items]);
  const showRepoName = showsRepoName(nav, scope, query);
  const heights = useMemo(() => items.map((item) => rowHeight(item.thread, showRepoName)), [items, showRepoName]);
  const today = useStartOfToday();
  const headers = useMemo(() => sectionStarts(items, new Date(today)), [items, today]);
  // Each row's top in pixels. A row that opens a section sits below its header.
  const rowOffsets = useMemo(() => {
    const offsets = new Map<string, number>();
    let top = 0;
    items.forEach((item, index) => {
      top += headers[index] === null ? 0 : HEADER_HEIGHT;
      offsets.set(item.key, top);
      top += heights[index];
    });
    return offsets;
  }, [items, headers, heights]);
  const noun = listNoun(nav, scope, query);
  const inYourPrs = nav.kind === 'authored' && nav.subject === 'pr';
  const mergedBranches = useDeleteMergedBranches(inYourPrs ? deletableYourPrs(items.map((item) => item.thread)) : [], inYourPrs);
  const showCategory = nav.kind === 'attention' && nav.category === undefined;
  const showTeams = isTeamList(nav);
  const { exiting, entering, sliding } = useRowMotion(items, rowOffsets, JSON.stringify([nav, filters, query, scope]));

  const previousIds = useRef<string[]>([]);
  const previousOffsets = useRef(new Map<string, number>());
  const previousHeights = useRef<number[]>([]);
  const { virtualizer, scrollerRef } = useSectionedVirtualizer({ ids, focusedId, headers, heights, resetKey: JSON.stringify([nav, filters]) });

  const { handleKeyDown, handleFocusRow, handleToggleSelect, handleToggleAll, allSelected, countInView, registerRow, tabbableId, tabbableRow, focusRowAfterRender } = useListNavigation({
    ids,
    virtualizer,
    focusedId,
    setFocusedId: useViewStore.getState().setFocusedId,
    open,
    selection,
    setSelection: useViewStore.getState().setSelection,
  });

  // Rows and headers above the viewport change the list's height. Shift the scroll offset by the same amount
  // so the focused row (or, without focus, the first visible row) stays where it was. At the top, new rows show.
  useLayoutEffect(() => {
    const previous = previousIds.current;
    const before = previousOffsets.current;
    const beforeHeights = previousHeights.current;
    previousIds.current = ids;
    previousOffsets.current = rowOffsets;
    previousHeights.current = heights;
    moveFocusOffRemovedRow(previous);
    const offset = virtualizer.scrollOffset ?? 0;
    if (offset <= 0 || previous.length === 0) {
      return;
    }
    const anchor = focusedId !== null && previous.includes(focusedId) ? focusedId : previous.find((id, index) => (before.get(id) ?? 0) + beforeHeights[index] > offset);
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
      focusAfterLastInput(document.getElementById('thread-list'));
    } else {
      focusRowAfterRender();
    }
  }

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

  // A chosen team stays a choice after its last item is done, so the user can still turn it off.
  const teams = useMemo(() => [...new Set([...teamsInList(visible, nav), ...filters.teams])].sort(), [visible, nav, filters.teams]);
  const filterGroups = useMemo(() => inboxFilterGroups(nav.kind === 'authored' ? nav.subject : null, teams, filters.teams), [nav, teams, filters.teams]);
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
      const narrowsByKind = Object.entries(filters).some(([group, choices]) => group !== 'readStates' && choices.length > 0);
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
    return (
      <SectionedGrid
        virtualizer={virtualizer}
        headers={headers}
        label={noun === 'item' ? 'Items' : 'Threads'}
        sliding={sliding}
        renderRow={(index, offset) => {
          const item = items[index];
          return (
            <ThreadRow
              item={item}
              index={index}
              offset={offset}
              showRepoName={showRepoName}
              showCategory={showCategory}
              showTeams={showTeams}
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
              onOpen={(id) => open(id, 'pointer')}
              onFocusRow={handleFocusRow}
            />
          );
        }}
      >
        {exiting
          .filter((row) => row.offset + rowHeight(row.item.thread, showRepoName) > windowStart && row.offset < windowEnd)
          .map((row) => (
            <ThreadRow
              key={`exiting-${row.item.key}`}
              item={row.item}
              index={0}
              offset={row.offset}
              showRepoName={showRepoName}
              showCategory={showCategory}
              showTeams={showTeams}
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
      </SectionedGrid>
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
