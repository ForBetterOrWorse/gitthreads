import { CheckIcon, DotFillIcon, DotIcon, ReadIcon, TagIcon } from '@primer/octicons-react';
import { ActionBar } from '@primer/react';
import { useMemo } from 'react';
import { labelsOf, selectPosts } from '../../news/select-posts';
import { sectionStartsOf } from '../../inbox/date-sections';
import type { NewsPost } from '../../ipc/bindings/NewsPost';
import { useNewsStore } from '../../store/news-store';
import { useSyncStore } from '../../store/sync-store';
import { useViewStore, type NewsScope } from '../../store/view-store';
import { describeNewsLoadFailure } from '../feedback/github-errors';
import { MissingContent } from '../feedback/missing-content';
import { HiddenHeading } from '../hidden-heading';
import { ShortcutIconButton } from '../shortcut-icon-button';
import { FilterMenu, type FilterGroup } from '../thread-list/filter-menu';
import { SHORTCUT_KEYS } from '../thread-list/row-actions';
import { SearchBox } from '../thread-list/search-box';
import { SectionedGrid } from '../thread-list/sectioned-grid';
import { EmptyList } from '../thread-list/empty-list';
import listStyles from '../thread-list/thread-list.module.css';
import { ThreadListToolbar } from '../thread-list/thread-list-toolbar';
import { useAnnounceResults } from '../thread-list/use-announce-results';
import { useListNavigation } from '../thread-list/use-list-navigation';
import { useRowMotion } from '../thread-list/use-row-motion';
import { useSectionedVirtualizer } from '../thread-list/use-sectioned-virtualizer';
import { useStartOfToday } from '../thread-list/use-start-of-today';
import styles from './news-list.module.css';
import { newsScopeLabel } from './news-kind';
import { NewsRow } from './news-row';
import { NEWS_SOURCES } from './news-sources';
import { openPost } from './open-post';

const READ_GROUP: FilterGroup = {
  id: 'readStates',
  heading: 'Read',
  options: [
    { value: 'read', label: 'Read', icon: DotIcon, tone: 'accent' },
    { value: 'unread', label: 'Unread', icon: DotFillIcon, tone: 'accent' },
  ],
};

const SOURCE_GROUP: FilterGroup = {
  id: 'sources',
  heading: 'Source',
  options: NEWS_SOURCES.map(({ source, title, icon }) => ({ value: source, label: title, icon, tone: 'muted' })),
};

function filterGroups(posts: readonly NewsPost[], scope: NewsScope | null): FilterGroup[] {
  const labels = labelsOf(posts, scope);
  const labelGroup: FilterGroup = { id: 'labels', heading: 'Labels', options: labels.map((product) => ({ value: product, label: product, icon: TagIcon, tone: 'muted' })) };
  return [...(scope === null ? [SOURCE_GROUP] : []), READ_GROUP, ...(labels.length === 0 ? [] : [labelGroup])];
}

type BulkAction = 'done' | 'read' | 'unread';

function BulkBar({ onAction }: { onAction: (action: BulkAction) => void }) {
  return (
    <ActionBar aria-label="Bulk actions" size="small" flush>
      <ShortcutIconButton inActionBar icon={CheckIcon} aria-label="Mark as done" shortcut={SHORTCUT_KEYS.done} onClick={() => onAction('done')} />
      <ShortcutIconButton inActionBar icon={ReadIcon} aria-label="Mark as read" shortcut={SHORTCUT_KEYS.read} onClick={() => onAction('read')} />
      <ShortcutIconButton inActionBar icon={DotFillIcon} aria-label="Mark as unread" shortcut={SHORTCUT_KEYS.unread} onClick={() => onAction('unread')} />
    </ActionBar>
  );
}

export function NewsList() {
  const posts = useNewsStore((state) => state.posts);
  const lastCheck = useNewsStore((state) => state.lastCheck);
  const offline = useSyncStore((state) => state.syncStatus?.state === 'offline');
  const { scope, query, filters, selection, focusedId, openId } = useViewStore((state) => state.news);

  const items = useMemo(() => selectPosts(posts, { scope, query, filters }), [posts, scope, query, filters]);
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
  // The news has no search scope, so the query always applies to the whole list.
  useAnnounceResults(items.length, 'post', { nav: scope, query, scope: 'view', filters });
  const groups = useMemo(() => filterGroups(posts, scope), [posts, scope]);

  const viewKey = JSON.stringify([scope, query, filters]);
  const { virtualizer, scrollerRef, rowOffsets } = useSectionedVirtualizer({ ids, focusedId, headers, resetKey: JSON.stringify([scope, filters]) });
  const { exiting, entering, sliding } = useRowMotion(items, ids, rowOffsets, viewKey);

  const { handleKeyDown, handleFocusRow, handleToggleSelect, handleToggleAll, allSelected, countInView, registerRow, tabbableId, focusList } = useListNavigation({
    paneId: 'news-list',
    ids,
    viewKey,
    virtualizer,
    focusedId,
    setFocusedId: useViewStore.getState().setNewsFocusedId,
    open: openPost,
    selection,
    setSelection: useViewStore.getState().setNewsSelection,
  });

  function handleBulkAction(action: BulkAction) {
    const { selection: selected } = useViewStore.getState().news;
    const guids = ids.filter((id) => selected.has(id));
    const store = useNewsStore.getState();
    void (action === 'done' ? store.markDone(guids) : store.setRead(guids, action === 'read'));
  }

  function handleDone(post: NewsPost) {
    void useNewsStore.getState().markDone([post.guid]);
  }

  function handleToggleRead(post: NewsPost) {
    void useNewsStore.getState().setRead([post.guid], !post.read);
  }

  function renderEmpty() {
    const view = useViewStore.getState();
    if (posts.length === 0) {
      if (lastCheck?.ok === false) {
        const { title, description, icon } = describeNewsLoadFailure({ offline, nextCheckAt: lastCheck.nextAt });
        return (
          <div className={styles.missing}>
            <MissingContent headingLevel="h3" title={title} description={description} icon={icon} />
          </div>
        );
      }
      return <EmptyList heading="No news posts" />;
    }
    const everything = (override: Partial<typeof filters>) => selectPosts(posts, { scope, query, filters: { ...filters, ...override } }).length > 0;
    if ((filters.sources.length > 0 || filters.labels.length > 0) && everything({ sources: [], labels: [] })) {
      // The read state stays, so clearing the other filters keeps an Unread reader in Unread.
      return <EmptyList heading="No posts match the filters" action={{ label: 'Clear filters', onClick: () => view.setNewsFilters({ ...filters, sources: [], labels: [] }) }} />;
    }
    if (query.trim() !== '') {
      return <EmptyList heading={`No posts match "${query.trim()}"`} />;
    }
    // Read and Unread together show every post, so only one of them alone can empty the list.
    if (filters.readStates.length === 1 && everything({ readStates: [] })) {
      return <EmptyList heading={`No ${filters.readStates[0]} posts`} action={{ label: 'Show all', onClick: () => view.setNewsFilters({ ...filters, readStates: [] }) }} />;
    }
    return <EmptyList heading="No posts of this type" />;
  }

  function renderBody() {
    if (items.length === 0) {
      return renderEmpty();
    }
    return (
      <SectionedGrid
        virtualizer={virtualizer}
        headers={headers}
        label="Posts"
        sliding={sliding}
        renderRow={(index, offset) => {
          const post = items[index];
          return (
            <NewsRow
              post={post}
              showSource={scope === null}
              index={index}
              offset={offset}
              open={post.guid === openId}
              tabbable={post.guid === tabbableId}
              selected={selection.has(post.guid)}
              onToggleSelect={handleToggleSelect}
              registerRow={registerRow}
              onKeyDown={handleKeyDown}
              onOpen={(guid) => openPost(guid, 'pointer')}
              onFocusRow={handleFocusRow}
              onDone={handleDone}
              onToggleRead={handleToggleRead}
              sliding={sliding}
              entering={entering.has(post.guid)}
            />
          );
        }}
        exiting={exiting}
        renderExitingRow={(post, offset) => (
          <NewsRow
            post={post}
            showSource={scope === null}
            index={0}
            offset={offset}
            open={false}
            tabbable={false}
            selected={false}
            exiting
            onToggleSelect={handleToggleSelect}
            registerRow={registerRow}
            onKeyDown={handleKeyDown}
            onOpen={() => undefined}
            onFocusRow={() => undefined}
            onDone={handleDone}
            onToggleRead={handleToggleRead}
          />
        )}
      />
    );
  }

  return (
    <div className={listStyles.list}>
      <HiddenHeading level="h2">{scope === null ? newsScopeLabel(null) : `Posts in ${newsScopeLabel(scope)}`}</HiddenHeading>
      <SearchBox
        value={query}
        onChange={(value) => useViewStore.getState().setNewsQuery(value)}
        placeholder="Search titles"
        onExit={focusList}
        trailing={<FilterMenu groups={groups} selection={filters} onSelectionChange={(value) => useViewStore.getState().setNewsFilters(value)} />}
      />
      <ThreadListToolbar selectedCount={countInView(selection)} allSelected={allSelected} onToggleAll={handleToggleAll} noun="post" bulkActions={<BulkBar onAction={handleBulkAction} />} />
      <div ref={scrollerRef} className={listStyles.scroller} data-testid="news-list-scroller">
        {renderBody()}
      </div>
    </div>
  );
}
