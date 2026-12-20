import { CheckIcon, DotFillIcon, DotIcon, ReadIcon, TagIcon } from '@primer/octicons-react';
import { ActionBar } from '@primer/react';
import { useMemo } from 'react';
import { labelsOf, selectPosts } from '../../news/select-posts';
import { focusWithRing } from '../../hooks/focus-pane';
import { sectionStartsOf } from '../../inbox/date-sections';
import { openLink } from '../../ipc/commands';
import type { NewsPost } from '../../ipc/bindings/NewsPost';
import type { Source } from '../../ipc/bindings/Source';
import { useNewsStore } from '../../store/news-store';
import { useSyncStore } from '../../store/sync-store';
import { useViewStore } from '../../store/view-store';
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
import { useSectionedVirtualizer } from '../thread-list/use-sectioned-virtualizer';
import { useStartOfToday } from '../thread-list/use-start-of-today';
import styles from './news-list.module.css';
import { newsScopeLabel } from './news-kind';
import { NewsRow } from './news-row';
import { openPost } from './open-post';

const READ_GROUP: FilterGroup = {
  id: 'readStates',
  heading: 'Read',
  options: [
    { value: 'read', label: 'Read', icon: DotIcon, tone: 'accent' },
    { value: 'unread', label: 'Unread', icon: DotFillIcon, tone: 'accent' },
  ],
};

function filterGroups(posts: readonly NewsPost[], source: Source): FilterGroup[] {
  const labels = labelsOf(posts, source);
  const labelGroup: FilterGroup = { id: 'labels', heading: 'Labels', options: labels.map((product) => ({ value: product, label: product, icon: TagIcon, tone: 'muted' })) };
  return labels.length === 0 ? [READ_GROUP] : [READ_GROUP, labelGroup];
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
  const { source, kind, query, filters, selection, focusedId, openId } = useViewStore((state) => state.news);

  const items = useMemo(() => selectPosts(posts, { source, kind, query, filters }), [posts, source, kind, query, filters]);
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
  useAnnounceResults(items.length, 'post', { nav: kind, query, scope: 'view', filters });
  const groups = useMemo(() => filterGroups(posts, source), [posts, source]);

  const { virtualizer, scrollerRef } = useSectionedVirtualizer({ ids, focusedId, headers, resetKey: JSON.stringify([kind, filters]) });

  const { handleKeyDown, handleFocusRow, handleToggleSelect, handleToggleAll, allSelected, countInView, registerRow, tabbableId, tabbableRow } = useListNavigation({
    ids,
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

  function focusList() {
    focusWithRing(tabbableRow() ?? document.getElementById('news-list'));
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
    const everything = (override: Partial<typeof filters>) => selectPosts(posts, { source, kind, query, filters: { ...filters, ...override } }).length > 0;
    if (filters.labels.length > 0 && everything({ labels: [] })) {
      // The read state stays, so clearing the labels keeps an Unread reader in Unread.
      return <EmptyList heading="No posts match the filters" action={{ label: 'Clear filters', onClick: () => view.setNewsFilters({ readStates: filters.readStates, labels: [] }) }} />;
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
        renderRow={(index, offset) => {
          const post = items[index];
          return (
            <NewsRow
              post={post}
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
              onDone={(target) => void useNewsStore.getState().markDone([target.guid])}
              onToggleRead={(target) => void useNewsStore.getState().setRead([target.guid], !target.read)}
              onOpenOnGithub={(target) => void openLink(target.url)}
            />
          );
        }}
      />
    );
  }

  return (
    <div className={listStyles.list}>
      <HiddenHeading level="h2">{`Posts in ${newsScopeLabel(source, kind)}`}</HiddenHeading>
      <SearchBox
        value={query}
        onChange={(value) => useViewStore.getState().setNewsQuery(value)}
        placeholder="Search titles"
        onExit={focusList}
        trailing={<FilterMenu groups={groups} selection={filters} onSelectionChange={(value) => useViewStore.getState().setNewsFilters(value)} />}
      />
      <ThreadListToolbar count={items.length} selectedCount={countInView(selection)} allSelected={allSelected} onToggleAll={handleToggleAll} noun="post" bulkActions={<BulkBar onAction={handleBulkAction} />} />
      <div ref={scrollerRef} className={listStyles.scroller} data-testid="news-list-scroller">
        {renderBody()}
      </div>
    </div>
  );
}
