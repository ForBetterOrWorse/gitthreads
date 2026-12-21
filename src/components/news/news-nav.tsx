import { BookIcon, GlobeIcon } from '@primer/octicons-react';
import { TreeView } from '@primer/react';
import { useMemo, type ReactNode } from 'react';
import type { Source } from '../../ipc/bindings/Source';
import { newsTree, type SourceTree } from '../../news/select-posts';
import { useNewsStore } from '../../store/news-store';
import { sectionId } from '../../store/sidebar-expansion-store';
import { useViewStore } from '../../store/view-store';
import { useExpandAncestors } from '../sidebar-tree/expansion';
import { SidebarItem } from '../sidebar-tree/sidebar-item';
import { SidebarSection } from '../sidebar-tree/sidebar-section';
import { newsKind } from './news-kind';

type SourceGroupProps = {
  source: Source;
  title: string;
  allLabel: string;
  allIcon: ReactNode;
  tree: SourceTree;
};

/** A folding section row like the inbox's Priority, then the source's All item and its types or sections. */
function SourceGroup({ source, title, allLabel, allIcon, tree }: SourceGroupProps) {
  // `undefined` when another source is selected, so no item here is current.
  const current = useViewStore((state) => (state.news.source === source ? state.news.kind : undefined));
  const select = (kind: string | null) => useViewStore.getState().setNewsScope(source, kind);
  return (
    <SidebarSection id={sectionId(source)} title={title}>
      <SidebarItem id={`${source}:all`} label={allLabel} count={tree.total} current={current === null} icon={allIcon} onSelect={() => select(null)} />
      {tree.kinds.map(({ kind, unread }) => {
        const { label, icon: KindIcon } = newsKind(source, kind);
        return <SidebarItem key={kind} id={`${source}:${kind}`} label={label} count={unread} current={current === kind} icon={<KindIcon />} onSelect={() => select(kind)} />;
      })}
    </SidebarSection>
  );
}

/** A post has one source and one kind, so each post is under its source's All item and one other item. */
export function NewsNav() {
  const posts = useNewsStore((state) => state.posts);
  const tree = useMemo(() => newsTree(posts), [posts]);
  const source = useViewStore((state) => state.news.source);
  const kind = useViewStore((state) => state.news.kind);
  // Each change of list, from the sidebar or loading held posts, expands its source so its row shows.
  // Keyed on the list alone, since the news view changes on every search, focus, and selection.
  useExpandAncestors(`${source}:${kind ?? ''}`, [sectionId(source)]);
  return (
    <TreeView aria-label="Lists">
      <SourceGroup source="changelog" title="Changelog" allLabel="All updates" allIcon={<GlobeIcon />} tree={tree.changelog} />
      <SourceGroup source="blog" title="Blog" allLabel="All posts" allIcon={<BookIcon />} tree={tree.blog} />
    </TreeView>
  );
}
