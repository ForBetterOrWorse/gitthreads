import type { Icon } from '@primer/octicons-react';
import type { Source } from '../../ipc/bindings/Source';
import { mixesSources, type SourceTree } from '../../news/select-posts';
import { sectionId } from '../../store/sidebar-expansion-store';
import { useViewStore } from '../../store/view-store';
import { useExpandAncestors } from '../sidebar-tree/expansion';
import { SidebarItem } from '../sidebar-tree/sidebar-item';
import { SidebarSection } from '../sidebar-tree/sidebar-section';
import { SidebarTree } from '../sidebar-tree/sidebar-tree';
import { newsKind, newsScopeLabel } from './news-kind';
import { ALL_POSTS_ICON as AllPostsIcon, BOOKMARKED_ICON as BookmarkedIcon, NEWS_SOURCES, useNewsTree } from './news-sources';

type SourceGroupProps = {
  source: Source;
  title: string;
  icon: Icon;
  tree: SourceTree;
};

/** A folding row like the inbox's Organizations, with the source's types or sections. */
function SourceGroup({ source, title, icon: SourceIcon, tree }: SourceGroupProps) {
  const current = useViewStore((state) => (!mixesSources(state.news.scope) && state.news.scope.source === source ? state.news.scope.kind : null));
  return (
    <SidebarSection id={sectionId(source)} title={title} icon={<SourceIcon />}>
      {tree.kinds.map(({ kind, unread }) => (
        <SidebarItem key={kind} id={`${source}:${kind}`} label={newsKind(source, kind).label} count={unread} current={current === kind} onSelect={() => useViewStore.getState().openNewsList({ source, kind })} />
      ))}
    </SidebarSection>
  );
}

/** All posts, Bookmarked while a post is, then a group per source that has posts. */
export function NewsNav() {
  const tree = useNewsTree();
  const scope = useViewStore((state) => state.news.scope);
  // Each change of list expands its source so its row shows.
  useExpandAncestors(scope, mixesSources(scope) ? [] : [sectionId(scope.source)]);
  return (
    <SidebarTree label="Lists">
      <SidebarItem id="all-posts" label={newsScopeLabel(null)} count={tree.unread} current={scope === null} icon={<AllPostsIcon />} onSelect={() => useViewStore.getState().openNewsList(null)} />
      {tree.hasBookmarks ? (
        <SidebarItem id="bookmarked-posts" label={newsScopeLabel('bookmarked')} count={tree.bookmarkedUnread} current={scope === 'bookmarked'} icon={<BookmarkedIcon />} onSelect={() => useViewStore.getState().openNewsList('bookmarked')} />
      ) : null}
      {NEWS_SOURCES.filter(({ source }) => tree[source].kinds.length > 0).map(({ source, title, icon }) => (
        <SourceGroup key={source} source={source} title={title} icon={icon} tree={tree[source]} />
      ))}
    </SidebarTree>
  );
}
