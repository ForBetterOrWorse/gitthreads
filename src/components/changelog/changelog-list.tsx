import { CheckIcon, DotFillIcon, DotIcon, ReadIcon, TagIcon } from '@primer/octicons-react';
import { ActionBar } from '@primer/react';
import { defaultRangeExtractor, useVirtualizer, type Range } from '@tanstack/react-virtual';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties } from 'react';
import { productsOf, selectPosts } from '../../changelog/select-posts';
import { focusWithRing } from '../../hooks/focus-pane';
import { sectionStartsOf } from '../../inbox/date-sections';
import { openLink } from '../../ipc/commands';
import type { ChangelogPost } from '../../ipc/bindings/ChangelogPost';
import { useChangelogStore } from '../../store/changelog-store';
import { usePreferencesStore } from '../../store/preferences-store';
import { useSyncStore } from '../../store/sync-store';
import { useViewStore } from '../../store/view-store';
import { describeChangelogLoadFailure } from '../feedback/github-errors';
import { MissingContent } from '../feedback/missing-content';
import { HiddenHeading } from '../hidden-heading';
import { FilterMenu, type FilterGroup } from '../thread-list/filter-menu';
import { SHORTCUT_KEYS } from '../thread-list/row-actions';
import { SearchBox } from '../thread-list/search-box';
import { HEADER_HEIGHT, SectionHeader } from '../thread-list/section-header';
import { EmptyList } from '../thread-list/thread-list';
import listStyles from '../thread-list/thread-list.module.css';
import { ThreadListToolbar } from '../thread-list/thread-list-toolbar';
import { useAnnounceResults } from '../thread-list/use-announce-results';
import { useListNavigation } from '../thread-list/use-list-navigation';
import { useStartOfToday } from '../thread-list/use-start-of-today';
import { ROW_HEIGHT } from '../thread-list/thread-row';
import styles from './changelog-list.module.css';
import { changelogKind } from './changelog-kind';
import { ChangelogRow } from './changelog-row';
import { openPost } from './open-post';

const OVERSCAN = 8;

const READ_GROUP: FilterGroup = {
  id: 'readStates',
  heading: 'Read',
  options: [
    { value: 'read', label: 'Read', icon: DotIcon, tone: 'accent' },
    { value: 'unread', label: 'Unread', icon: DotFillIcon, tone: 'accent' },
  ],
};

function filterGroups(posts: readonly ChangelogPost[]): FilterGroup[] {
  const products = productsOf(posts);
  const labelGroup: FilterGroup = { id: 'products', heading: 'Labels', options: products.map((product) => ({ value: product, label: product, icon: TagIcon, tone: 'muted' })) };
  return products.length === 0 ? [READ_GROUP] : [READ_GROUP, labelGroup];
}

type BulkAction = 'done' | 'read' | 'unread';

function BulkBar({ onAction }: { onAction: (action: BulkAction) => void }) {
  const singleKeyShortcuts = usePreferencesStore((state) => state.singleKeyShortcuts);
  const hint = (action: BulkAction) => (singleKeyShortcuts ? SHORTCUT_KEYS[action] : undefined);
  return (
    <ActionBar aria-label="Bulk actions" size="small" flush>
      <ActionBar.IconButton icon={CheckIcon} aria-label="Mark as done" keybindingHint={hint('done')} onClick={() => onAction('done')} />
      <ActionBar.IconButton icon={ReadIcon} aria-label="Mark as read" keybindingHint={hint('read')} onClick={() => onAction('read')} />
      <ActionBar.IconButton icon={DotFillIcon} aria-label="Mark as unread" keybindingHint={hint('unread')} onClick={() => onAction('unread')} />
    </ActionBar>
  );
}

export function ChangelogList() {
  const posts = useChangelogStore((state) => state.posts);
  const lastCheck = useChangelogStore((state) => state.lastCheck);
  const offline = useSyncStore((state) => state.syncStatus?.state === 'offline');
  const { kind, query, filters, selection, focusedId, openId } = useViewStore((state) => state.changelog);

  const items = useMemo(() => selectPosts(posts, { kind, query, filters }), [posts, kind, query, filters]);
  const ids = useMemo(() => items.map((post) => post.guid), [items]);
  const today = useStartOfToday();
  const headers = useMemo(
    () =>
      sectionStartsOf(
        items.map((post) => post.publishedAt),
        new Date(today)
      ),
    [items, today]
  );
  // The changelog has no search scope, so the query always applies to the whole list.
  useAnnounceResults(items.length, 'post', { nav: kind, query, scope: 'view', filters });
  const focusedIndex = focusedId === null ? -1 : ids.indexOf(focusedId);
  const groups = useMemo(() => filterGroups(posts), [posts]);

  const scrollerRef = useRef<HTMLDivElement>(null);

  // A focused row that scrolled out of the window stays mounted, so focus is not lost.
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
    // A virtual item is a row plus the header above it, if any, so indexes stay post indexes.
    estimateSize: (index) => ROW_HEIGHT + (headers[index] === null ? 0 : HEADER_HEIGHT),
    getItemKey: (index) => ids[index],
    overscan: OVERSCAN,
    rangeExtractor,
  });

  const { handleKeyDown, handleToggleSelect, handleToggleAll, allSelected, countInView, registerRow, tabbableId, tabbableRow } = useListNavigation({
    ids,
    virtualizer,
    focusedId,
    setFocusedId: useViewStore.getState().setChangelogFocusedId,
    setOpenId: openPost,
    selection,
    setSelection: useViewStore.getState().setChangelogSelection,
  });

  // The virtualizer caches sizes by count and key, so a header that appears or moves while both stay the same needs a new measurement.
  useLayoutEffect(() => {
    virtualizer.measure();
  }, [virtualizer, headers]);

  useEffect(() => {
    virtualizer.scrollToOffset(0);
    // A different type or filter starts at the top.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, filters]);

  function handleBulkAction(action: BulkAction) {
    const { selection: selected } = useViewStore.getState().changelog;
    const guids = ids.filter((id) => selected.has(id));
    const store = useChangelogStore.getState();
    void (action === 'done' ? store.markDone(guids) : store.setRead(guids, action === 'read'));
  }

  function focusList() {
    focusWithRing(tabbableRow() ?? document.getElementById('changelog-list'));
  }

  function renderEmpty() {
    const view = useViewStore.getState();
    if (posts.length === 0) {
      if (lastCheck?.ok === false) {
        const { title, description, icon } = describeChangelogLoadFailure({ offline, nextCheckAt: lastCheck.nextAt });
        return (
          <div className={styles.missing}>
            <MissingContent headingLevel="h3" title={title} description={description} icon={icon} />
          </div>
        );
      }
      return <EmptyList heading="No changelog posts" />;
    }
    const everything = (override: Partial<typeof filters>) => selectPosts(posts, { kind, query, filters: { ...filters, ...override } }).length > 0;
    if (filters.products.length > 0 && everything({ products: [] })) {
      // The read state stays, so clearing the labels keeps an Unread reader in Unread.
      return <EmptyList heading="No posts match the filters" action={{ label: 'Clear filters', onClick: () => view.setChangelogFilters({ readStates: filters.readStates, products: [] }) }} />;
    }
    if (query.trim() !== '') {
      return <EmptyList heading={`No posts match "${query.trim()}"`} />;
    }
    // Read and Unread together show every post, so only one of them alone can empty the list.
    if (filters.readStates.length === 1 && everything({ readStates: [] })) {
      return <EmptyList heading={`No ${filters.readStates[0]} posts`} action={{ label: 'Show all', onClick: () => view.setChangelogFilters({ ...filters, readStates: [] }) }} />;
    }
    return <EmptyList heading="No posts of this type" />;
  }

  function renderBody() {
    if (items.length === 0) {
      return renderEmpty();
    }
    const listSize = { '--list-size': `${virtualizer.getTotalSize()}px` } as CSSProperties;
    return (
      <div className={listStyles.grid} role="grid" aria-label="Posts" aria-multiselectable="true" aria-rowcount={items.length} style={listSize}>
        {virtualizer.getVirtualItems().map((virtualItem) => {
          const post = items[virtualItem.index];
          const section = headers[virtualItem.index];
          return (
            <Fragment key={virtualItem.key}>
              {section === null ? null : <SectionHeader section={section} offset={virtualItem.start} sliding={false} />}
              <ChangelogRow
                post={post}
                index={virtualItem.index}
                offset={virtualItem.start + (section === null ? 0 : HEADER_HEIGHT)}
                open={post.guid === openId}
                tabbable={post.guid === tabbableId}
                selected={selection.has(post.guid)}
                onToggleSelect={handleToggleSelect}
                registerRow={registerRow}
                onKeyDown={handleKeyDown}
                onOpen={openPost}
                onFocusRow={(guid) => {
                  if (useViewStore.getState().changelog.focusedId !== guid) {
                    useViewStore.getState().setChangelogFocusedId(guid);
                  }
                }}
                onDone={(target) => void useChangelogStore.getState().markDone([target.guid])}
                onToggleRead={(target) => void useChangelogStore.getState().setRead([target.guid], !target.read)}
                onOpenOnGithub={(target) => void openLink(target.url)}
              />
            </Fragment>
          );
        })}
      </div>
    );
  }

  return (
    <div className={listStyles.list}>
      <HiddenHeading level="h2">{`Posts in ${kind === null ? 'All updates' : changelogKind(kind).label}`}</HiddenHeading>
      <SearchBox
        value={query}
        onChange={(value) => useViewStore.getState().setChangelogQuery(value)}
        placeholder="Search titles"
        onExit={focusList}
        trailing={<FilterMenu groups={groups} selection={filters} onSelectionChange={(value) => useViewStore.getState().setChangelogFilters(value)} />}
      />
      <ThreadListToolbar count={items.length} selectedCount={countInView(selection)} allSelected={allSelected} onToggleAll={handleToggleAll} noun="post" bulkActions={<BulkBar onAction={handleBulkAction} />} />
      <div ref={scrollerRef} className={listStyles.scroller} data-testid="changelog-list-scroller">
        {renderBody()}
      </div>
    </div>
  );
}
