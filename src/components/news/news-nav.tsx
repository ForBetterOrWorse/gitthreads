import { TreeView } from '@primer/react';
import type { Source } from '../../ipc/bindings/Source';
import type { SourceTree } from '../../news/select-posts';
import { sectionId } from '../../store/sidebar-expansion-store';
import { useViewStore } from '../../store/view-store';
import { useExpandAncestors } from '../sidebar-tree/expansion';
import { SidebarItem } from '../sidebar-tree/sidebar-item';
import { SidebarSection } from '../sidebar-tree/sidebar-section';
import { newsKind, newsScopeLabel } from './news-kind';
import { ALL_POSTS_ICON as AllPostsIcon, NEWS_SOURCES, useNewsTree } from './news-sources';

type SourceGroupProps = {
  source: Source;
  title: string;
  tree: SourceTree;
};

/** A folding section row like the inbox's Priority, with the source's types or sections. */
function SourceGroup({ source, title, tree }: SourceGroupProps) {
  const current = useViewStore((state) => (state.news.scope?.source === source ? state.news.scope.kind : null));
  return (
    <SidebarSection id={sectionId(source)} title={title}>
      {tree.kinds.map(({ kind, unread }) => {
        const { label, icon: KindIcon } = newsKind(source, kind);
        return <SidebarItem key={kind} id={`${source}:${kind}`} label={label} count={unread} current={current === kind} icon={<KindIcon />} onSelect={() => useViewStore.getState().openNewsList({ source, kind })} />;
      })}
    </SidebarSection>
  );
}

/** All posts, then a group per source that has posts. */
export function NewsNav() {
  const tree = useNewsTree();
  const scope = useViewStore((state) => state.news.scope);
  // Each change of list expands its source so its row shows.
  useExpandAncestors(scope, scope === null ? [] : [sectionId(scope.source)]);
  return (
    <TreeView aria-label="Lists">
      <SidebarItem id="all-posts" label={newsScopeLabel(null)} count={tree.unread} current={scope === null} icon={<AllPostsIcon />} onSelect={() => useViewStore.getState().openNewsList(null)} />
      {NEWS_SOURCES.filter(({ source }) => tree[source].kinds.length > 0).map(({ source, title }) => (
        <SourceGroup key={source} source={source} title={title} tree={tree[source]} />
      ))}
    </TreeView>
  );
}
