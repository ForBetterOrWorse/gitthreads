import { Stack } from '@primer/react';
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual';
import { Blankslate, SkeletonText } from '@primer/react/experimental';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties, type KeyboardEvent } from 'react';
import { openItemsOnGithub } from '../conversation/open-on-github';
import { ATTENTION_LABELS } from '../../inbox/build-nav-tree';
import { focusWithRing } from '../../hooks/focus-pane';
import { runTriageAction } from '../../inbox/run-triage-action';
import { listNoun, selectItems, showsRepoName, type ListNoun } from '../../inbox/select-items';
import { applyPending, useInboxStore, type TriageKind } from '../../store/inbox-store';
import { useSyncStore } from '../../store/sync-store';
import { useViewStore, type NavKey } from '../../store/view-store';
import { announce } from '../live-region/announce';
import styles from './thread-list.module.css';
import type { BulkActionKind } from './bulk-action-bar';
import { FailureBanner } from './failure-banner';
import { SearchBox } from './search-box';
import { ThreadListToolbar } from './thread-list-toolbar';
import { ROW_HEIGHT, ThreadRow } from './thread-row';
import { useAnnounceResults } from './use-announce-results';
import { useRowMotion } from './use-row-motion';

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

export function ThreadList() {
  const threads = useInboxStore((state) => state.threads);
  const pending = useInboxStore((state) => state.pending);
  const nav = useViewStore((state) => state.nav);
  const unreadOnly = useViewStore((state) => state.unreadOnly);
  const stateFilter = useViewStore((state) => state.stateFilter);
  const query = useViewStore((state) => state.query);
  const scope = useViewStore((state) => state.scope);
  const focusedId = useViewStore((state) => state.focusedId);
  const openId = useViewStore((state) => state.openId);
  const selection = useViewStore((state) => state.selection);
  const unavailableReason = useSyncStore((state) => (state.syncStatus?.state === 'offline' ? 'Unavailable offline' : null));
  const firstSync = useSyncStore((state) => state.syncStatus?.state === 'syncing' && state.syncStatus.lastUpdatedAt === null);

  const visible = useMemo(() => applyPending(threads, pending), [threads, pending]);
  const items = useMemo(() => selectItems(visible, { nav, unreadOnly, stateFilter, query, scope }), [visible, nav, unreadOnly, stateFilter, query, scope]);
  const ids = useMemo(() => items.map((item) => item.key), [items]);
  const noun = listNoun(nav, scope, query);
  const focusedIndex = focusedId === null ? -1 : ids.indexOf(focusedId);
  const showRepoName = showsRepoName(nav, scope, query);
  const showCategory = nav.kind === 'inbox' || (nav.kind === 'attention' && nav.category === undefined);
  const { exiting, entering, sliding } = useRowMotion(items, JSON.stringify([nav, unreadOnly, stateFilter, query, scope]));

  const scrollerRef = useRef<HTMLDivElement>(null);
  const rowElements = useRef(new Map<string, HTMLElement>());
  const focusAfterRender = useRef(false);
  const previousIds = useRef<string[]>([]);
  const anchorId = useRef<string | null>(null);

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
    estimateSize: () => ROW_HEIGHT,
    getItemKey: (index) => ids[index],
    overscan: OVERSCAN,
    rangeExtractor,
  });

  // Rows above the viewport change the list's height. Shift the scroll offset by the same amount so the
  // focused row (or, without focus, the first visible row) stays where it was. At the top, new rows show.
  useLayoutEffect(() => {
    const previous = previousIds.current;
    previousIds.current = ids;
    moveFocusOffRemovedRow(previous);
    const offset = virtualizer.scrollOffset ?? 0;
    if (offset <= 0 || previous.length === 0) {
      return;
    }
    const anchor = focusedId !== null && previous.includes(focusedId) ? focusedId : previous[Math.floor(offset / ROW_HEIGHT)];
    const next = ids.indexOf(anchor);
    const delta = next - previous.indexOf(anchor);
    if (next >= 0 && delta !== 0) {
      virtualizer.scrollToOffset(offset + delta * ROW_HEIGHT);
    }
    // Runs only when the list changes, not when focus moves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids]);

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
      focusAfterRender.current = true;
    }
  }

  useEffect(() => {
    virtualizer.scrollToOffset(0);
    // A different view starts at the top.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nav, unreadOnly, stateFilter]);

  useEffect(() => {
    if (focusAfterRender.current && focusedId !== null) {
      focusAfterRender.current = false;
      focusWithRing(rowElements.current.get(focusedId), { preventScroll: true });
    }
  }, [focusedId]);

  const registerRow = useCallback((id: string, element: HTMLElement | null) => {
    if (element) {
      rowElements.current.set(id, element);
    } else {
      rowElements.current.delete(id);
    }
  }, []);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    const id = target.dataset.itemKey;
    if (id === undefined || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const current = ids.indexOf(id);
    if (event.key === 'Enter') {
      event.preventDefault();
      useViewStore.getState().setOpenId(id);
      return;
    }
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step === 0) {
      return;
    }
    event.preventDefault();
    const next = Math.min(Math.max(current + step, 0), ids.length - 1);
    focusAfterRender.current = true;
    useViewStore.getState().setFocusedId(ids[next]);
    virtualizer.scrollToIndex(next, { align: 'auto' });
    if (ids[next] === id) {
      focusAfterRender.current = false;
    }
  }

  // Threads hidden by a filter or search stay selected but are not counted.
  function countInView(set: Set<string>): number {
    return ids.filter((id) => set.has(id)).length;
  }

  function commitSelection(next: Set<string>) {
    useViewStore.getState().setSelection(next);
    const count = countInView(next);
    announce(count === 0 ? 'Selection cleared' : `${count} selected`);
  }

  function handleToggleSelect(id: string, range: boolean) {
    const next = new Set(useViewStore.getState().selection);
    const anchorIndex = anchorId.current === null ? -1 : ids.indexOf(anchorId.current);
    if (range && anchorIndex >= 0) {
      const index = ids.indexOf(id);
      for (let position = Math.min(anchorIndex, index); position <= Math.max(anchorIndex, index); position += 1) {
        next.add(ids[position]);
      }
    } else if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    anchorId.current = id;
    commitSelection(next);
  }

  function handleToggleAll() {
    commitSelection(allSelected ? new Set() : new Set(ids));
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
    const row = tabbableId === null ? undefined : rowElements.current.get(tabbableId);
    focusWithRing(row ?? document.getElementById('thread-list'));
  }

  const tabbableId = focusedIndex >= 0 ? focusedId : (ids[0] ?? null);
  const allSelected = ids.length > 0 && ids.every((id) => selection.has(id));
  const showSkeleton = firstSync && threads.length === 0;
  const count = showSkeleton ? null : items.length;
  useAnnounceResults(count, noun, { nav, query, scope, unreadOnly, stateFilter });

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
    if (items.length === 0 && query.trim() !== '') {
      return (
        <Stack justify="center" gap="none" className={styles.empty}>
          <Blankslate size="small">
            <Blankslate.Heading>{scope === 'view' ? `No ${noun}s match "${query.trim()}" in this list` : `No ${noun}s match "${query.trim()}" in all repositories`}</Blankslate.Heading>
            {scope === 'view' ? <Blankslate.PrimaryAction onClick={() => useViewStore.getState().setScope('all')}>Search all repositories</Blankslate.PrimaryAction> : null}
          </Blankslate>
        </Stack>
      );
    }
    if (items.length === 0) {
      const hasUnreadFilterHidden = unreadOnly && selectItems(visible, { nav, unreadOnly: false, stateFilter, query, scope }).length > 0;
      if (hasUnreadFilterHidden) {
        return (
          <Stack justify="center" gap="none" className={styles.empty}>
            <Blankslate size="small">
              <Blankslate.Heading>No unread {noun}s</Blankslate.Heading>
              <Blankslate.PrimaryAction onClick={() => useViewStore.getState().setUnreadOnly(false)}>Show all</Blankslate.PrimaryAction>
            </Blankslate>
          </Stack>
        );
      }
      return (
        <Stack justify="center" gap="none" className={styles.empty}>
          <Blankslate size="small">
            <Blankslate.Heading>{emptyHeading(nav, noun)}</Blankslate.Heading>
          </Blankslate>
        </Stack>
      );
    }
    const windowStart = virtualizer.scrollOffset ?? 0;
    const windowEnd = windowStart + (virtualizer.scrollRect?.height ?? 0);
    const listSize = { '--list-size': `${virtualizer.getTotalSize()}px` } as CSSProperties;
    return (
      <div className={styles.grid} role="grid" aria-label={noun === 'item' ? 'Items' : 'Threads'} aria-multiselectable="true" aria-rowcount={items.length} style={listSize}>
        {virtualizer.getVirtualItems().map((virtualItem) => {
          const item = items[virtualItem.index];
          return (
            <ThreadRow
              key={virtualItem.key}
              item={item}
              index={virtualItem.index}
              offset={virtualItem.start}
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
      <FailureBanner onDismiss={focusList} />
      <SearchBox onExit={focusList} />
      <ThreadListToolbar
        unreadOnly={unreadOnly}
        onUnreadOnlyChange={(value) => useViewStore.getState().setUnreadOnly(value)}
        authoredSubject={nav.kind === 'authored' ? nav.subject : null}
        stateFilter={stateFilter}
        onStateFilterChange={(value) => useViewStore.getState().setStateFilter(value)}
        count={count}
        selectedCount={countInView(selection)}
        allSelected={allSelected}
        onToggleAll={handleToggleAll}
        onBulkAction={handleBulkAction}
        onBulkOpen={handleBulkOpen}
        unavailableReason={unavailableReason}
        noun={noun}
      />
      <div ref={scrollerRef} className={styles.scroller}>
        {renderBody()}
      </div>
    </div>
  );
}
