import { InfoIcon } from '@primer/octicons-react';
import { SkeletonText } from '@primer/react/experimental';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { InfoPopupButton } from '../info-popup-button';
import { openItemsOnGithub } from '../conversation/open-on-github';
import { useStartOfToday } from '../../hooks/use-start-of-today';
import { ATTENTION_LABELS } from '../../inbox/build-nav-tree';
import { HiddenHeading } from '../hidden-heading';
import { ScrollContent } from '../scroll-content/scroll-content';
import { DailyTip } from '../tips/daily-tip';
import { SearchTip } from '../tips/search-tip';
import { useGithubUnavailableReason } from '../../hooks/use-rate-limit-hold';
import { useShortcutKey } from '../../hooks/use-shortcut-key';
import { runTriageAction } from '../../inbox/run-triage-action';
import { sectionStarts } from '../../inbox/date-sections';
import { openItem } from '../../inbox/open-item';
import { shownCategories } from '../../inbox/sidebar-rows';
import { isTeamList, listNoun, selectItems, showsReminders, showsRepoName, teamsInList, showsDone, type ListNoun } from '../../inbox/select-items';
import { listRows, useInboxStore, type TriageKind } from '../../store/inbox-store';
import { usePreferencesStore } from '../../store/preferences-store';
import { useRestoreStore } from '../../store/restore-store';
import { useTipsStore } from '../../store/tips-store';
import { selectLoadingInbox, useSyncStore } from '../../store/sync-store';
import { NO_FILTERS, useViewStore, type NavKey } from '../../store/view-store';
import styles from './thread-list.module.css';
import { BulkActionBar, type BulkActionKind } from './bulk-action-bar';
import { FilterMenu, doneFilterGroups, inboxFilterGroups, reminderFilterGroups } from './filter-menu';
import { SearchBox } from './search-box';
import { SectionedGrid } from './sectioned-grid';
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

const SKELETON_ROWS = 6;

/** What the info button above the open list explains, or `null` for a list whose name says enough. */
function listInfo(nav: NavKey): { label: string; paragraphs: string[] } | null {
  switch (nav.kind) {
    case 'inbox':
      return {
        label: 'About Inbox',
        paragraphs: ['This list shows threads from all your repositories, except the ones marked as done.', 'Specific events, such as mentions and review requests, are tracked separately in Need attention.'],
      };
    case 'attention':
      return nav.category === undefined
        ? {
            label: 'About Need attention',
            paragraphs: ['This list shows events that need your attention, such as mentions, review requests, and security alerts.', 'Full threads are tracked separately in Inbox.'],
          }
        : null;
    case 'reminders':
      return {
        label: 'About Reminders',
        paragraphs: ['This list shows threads you set a reminder for. After a reminder is due and you open its thread, the thread stays in this list for 7 days.'],
      };
    case 'done':
      return { label: 'About Done', paragraphs: ['This list shows threads that are marked as done. GitThreads keeps them for up to 3 months.', 'To keep a thread longer, bookmark it.'] };
    case 'bookmarked':
    case 'authored':
    case 'repo':
      return null;
  }
}

function viewName(nav: NavKey): string {
  switch (nav.kind) {
    case 'inbox':
      return 'Inbox';
    case 'attention':
      return nav.category ? ATTENTION_LABELS[nav.category] : 'Need attention';
    case 'bookmarked':
      return 'Bookmarked';
    case 'reminders':
      return 'Reminders';
    case 'done':
      return 'Done';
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
  if (nav.kind === 'done') {
    return 'No done threads';
  }
  return `No ${noun}s in ${viewName(nav)}`;
}

// Defined once, so the memoized rows see the same handlers on every render.
function openByPointer(id: string) {
  openItem(id, 'pointer');
}

function handleRowAction(kind: TriageKind, id: string) {
  runTriageAction(kind, [id]);
}

export function ThreadList() {
  const threads = useInboxStore((state) => state.threads);
  const pending = useInboxStore((state) => state.pending);
  const doneThreads = useInboxStore((state) => state.doneThreads);
  const nav = useViewStore((state) => state.nav);
  const filters = useViewStore((state) => state.filters);
  const query = useViewStore((state) => state.query);
  const scope = useViewStore((state) => state.scope);
  const focusedId = useViewStore((state) => state.focusedId);
  const openId = useViewStore((state) => state.openId);
  const selection = useViewStore((state) => state.selection);
  const sidebarRows = usePreferencesStore((state) => state.sidebarRows);
  const unavailableReason = useGithubUnavailableReason();
  const firstSync = useSyncStore(selectLoadingInbox);

  const visible = useMemo(() => listRows(threads, pending, doneThreads, { nav, scope, query }), [threads, pending, doneThreads, nav, scope, query]);
  const categories = useMemo(() => shownCategories(sidebarRows), [sidebarRows]);
  const items = useMemo(() => selectItems(visible, { nav, filters, query, scope, categories }), [visible, nav, filters, query, scope, categories]);
  const ids = useMemo(() => items.map((item) => item.key), [items]);
  const showRepoName = showsRepoName(nav, scope, query);
  const inReminders = showsReminders(nav, scope, query);
  const heights = useMemo(() => items.map((item) => rowHeight(item.thread, showRepoName, inReminders)), [items, showRepoName, inReminders]);
  const today = useStartOfToday();
  // The search tip names this key, so it would be no help without one.
  const commandPaletteKey = useShortcutKey('commandPalette');
  // Date headers assume a newest-first list, which Reminders is not.
  const headers = useMemo(() => (inReminders ? items.map(() => null) : sectionStarts(items, new Date(today))), [items, today, inReminders]);
  const noun = listNoun(nav, scope, query);
  const selected = items.filter((item) => selection.has(item.key));
  const inYourPrs = nav.kind === 'authored' && nav.subject === 'pr';
  const mergedBranches = useDeleteMergedBranches(inYourPrs ? deletableYourPrs(items.map((item) => item.thread)) : [], inYourPrs);
  const showCategory = nav.kind === 'attention' && nav.category === undefined;
  const showTeams = isTeamList(nav);
  const viewKey = JSON.stringify([nav, filters, query, scope]);
  const { virtualizer, scrollerRef, rowOffsets } = useSectionedVirtualizer({ ids, focusedId, headers, heights, resetKey: viewKey });
  const { exiting, entering, sliding } = useRowMotion(items, ids, rowOffsets, viewKey);

  const { handleKeyDown, handleFocusRow, handleToggleSelect, handleToggleAll, allSelected, countInView, registerRow, tabbableId, focusList } = useListNavigation({
    paneId: 'thread-list',
    ids,
    viewKey,
    virtualizer,
    focusedId,
    setFocusedId: useViewStore.getState().setFocusedId,
    open: openItem,
    selection,
    setSelection: useViewStore.getState().setSelection,
  });

  // A thread opened from the command palette or an alert can be anywhere in the list, and in Done before the rows load, so the list
  // scrolls to it once it has the row. Only once per opened thread, so a sync doesn't pull the reader back.
  const inDone = showsDone(nav, scope, query);
  // A search of all repositories shows more than the open list, so the list's explanation would be wrong.
  const info = scope === 'all' && query.trim() !== '' ? null : listInfo(nav);
  const loadingDone = inDone && doneThreads === null;
  const scrolledTo = useRef<string | null>(null);
  // A restored list keeps its own position, so its open thread counts as scrolled to already.
  const [restored] = useState(() => useRestoreStore.getState().list !== null);
  const keepScroll = useRef(restored);
  const restoreLoading = useRestoreStore((state) => state.loading);
  useEffect(() => {
    if (openId === null) {
      keepScroll.current = false;
      scrolledTo.current = null;
      return;
    }
    if (loadingDone || restoreLoading) {
      scrolledTo.current = null;
      return;
    }
    if (keepScroll.current) {
      keepScroll.current = false;
      scrolledTo.current = openId;
    }
    const index = ids.indexOf(openId);
    if (openId === focusedId && openId !== scrolledTo.current && index >= 0) {
      scrolledTo.current = openId;
      virtualizer.scrollToIndex(index, { align: 'auto' });
    }
  }, [loadingDone, restoreLoading, ids, focusedId, openId, virtualizer]);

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

  // A chosen team stays a choice after its last item is done, so the user can still turn it off.
  const teams = useMemo(() => [...new Set([...teamsInList(visible, nav), ...filters.teams])].sort(), [visible, nav, filters.teams]);
  const filterGroups = useMemo(() => {
    if (nav.kind === 'reminders') {
      return reminderFilterGroups(inReminders);
    }
    return nav.kind === 'done' ? doneFilterGroups() : inboxFilterGroups(nav.kind === 'authored' ? nav.subject : null, teams, filters.teams);
  }, [nav, inReminders, teams, filters.teams]);
  const showSkeleton = loadingDone || (firstSync && threads.length === 0 && !inDone);
  const count = showSkeleton ? null : items.length;
  useAnnounceResults(count, noun, { nav, query, scope, filters });

  const empty = !showSkeleton && items.length === 0;
  // Before the browser paints, so both panes never show a tip, even for a frame.
  useLayoutEffect(() => {
    const { setListEmpty } = useTipsStore.getState();
    setListEmpty(empty);
    return () => setListEmpty(false);
  }, [empty]);

  function renderEmpty() {
    const view = useViewStore.getState();
    // Only a group the menu shows counts, so a choice hidden in this list neither narrows it nor is offered to clear.
    const narrowsByKind = filterGroups.some(({ id }) => id !== 'readStates' && filters[id as keyof typeof filters].length > 0);
    if (narrowsByKind && selectItems(visible, { nav, filters: NO_FILTERS, query, scope, categories }).length > 0) {
      // The read state stays, as when the user opens another list, so clearing a type keeps an Unread reader in Unread.
      return (
        <EmptyList heading={`No ${noun}s match the filters`} action={{ label: 'Clear filters', onClick: () => view.setFilters({ ...NO_FILTERS, readStates: filters.readStates, reminders: inReminders ? [] : filters.reminders }) }} tip={<DailyTip />} />
      );
    }
    if (query.trim() !== '') {
      return scope === 'view' ? (
        <EmptyList heading={`No ${noun}s match "${query.trim()}" in this list`} action={{ label: 'Search all repositories', onClick: () => view.setScope('all') }} tip={<DailyTip />} />
      ) : (
        <EmptyList heading={`No ${noun}s match "${query.trim()}" in all repositories`} tip={commandPaletteKey === null ? <DailyTip /> : <SearchTip />} />
      );
    }
    // Read and Unread together show every entry, so only one of them alone can empty the list.
    const allReadStates = { ...filters, readStates: [] };
    if (filters.readStates.length === 1 && selectItems(visible, { nav, filters: allReadStates, query, scope, categories }).length > 0) {
      return <EmptyList heading={`No ${filters.readStates[0]} ${noun}s`} action={{ label: 'Show all', onClick: () => view.setFilters(allReadStates) }} tip={<DailyTip />} />;
    }
    return <EmptyList heading={emptyHeading(nav, noun)} tip={<DailyTip />} />;
  }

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
      return null;
    }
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
              reminderDay={inReminders ? today : undefined}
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
              onOpen={openByPointer}
              onFocusRow={handleFocusRow}
            />
          );
        }}
        exiting={exiting}
        renderExitingRow={(item, offset) => (
          <ThreadRow
            item={item}
            index={0}
            offset={offset}
            showRepoName={showRepoName}
            showCategory={showCategory}
            showTeams={showTeams}
            reminderDay={inReminders ? today : undefined}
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
        )}
      />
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
        viewActions={
          <>
            <DeleteMergedBranchesButton action={mergedBranches} />
            {info === null ? null : <InfoPopupButton key={info.label} icon={InfoIcon} {...info} />}
          </>
        }
        bulkActions={
          <BulkActionBar
            onAction={handleBulkAction}
            onOpen={handleBulkOpen}
            unavailableReason={unavailableReason}
            canUnsubscribe={selected.length === 0 || selected.some((item) => !item.thread.isDone && item.thread.canUnsubscribe)}
            doneOnly={showsDone(nav, scope, query) || (selected.length > 0 && selected.every((item) => item.thread.isDone))}
          />
        }
      />
      <div ref={scrollerRef} className={styles.scroller} data-list-scroller data-testid="thread-list-scroller">
        <ScrollContent contentKey={items.length === 0 ? null : viewKey}>{renderBody()}</ScrollContent>
      </div>
      {empty ? renderEmpty() : null}
    </div>
  );
}
