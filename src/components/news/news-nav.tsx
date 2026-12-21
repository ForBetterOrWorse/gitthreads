import { BookIcon, GlobeIcon } from '@primer/octicons-react';
import { TreeView } from '@primer/react';
import { useId, useMemo, type ReactNode } from 'react';
import type { Source } from '../../ipc/bindings/Source';
import { newsTree, type SourceTree } from '../../news/select-posts';
import { useNewsStore } from '../../store/news-store';
import { useViewStore } from '../../store/view-store';
import { SidebarItem } from '../sidebar-tree/sidebar-item';
import { newsKind } from './news-kind';
import styles from './news-nav.module.css';

type SourceGroupProps = {
  source: Source;
  title: string;
  allLabel: string;
  allIcon: ReactNode;
  tree: SourceTree;
  first?: boolean;
};

/** A heading like the inbox's Priority, then the source's All item and its types or sections. */
function SourceGroup({ source, title, allLabel, allIcon, tree, first }: SourceGroupProps) {
  const headingId = useId();
  // `undefined` when another source is selected, so no item here is current.
  const current = useViewStore((state) => (state.news.source === source ? state.news.kind : undefined));
  const select = (kind: string | null) => useViewStore.getState().setNewsScope(source, kind);
  return (
    <div className={first ? undefined : styles.groupStart}>
      <h3 id={headingId} className={styles.groupHeading}>
        {title}
      </h3>
      <TreeView aria-labelledby={headingId}>
        <SidebarItem id={`${source}:all`} label={allLabel} count={tree.total} current={current === null} icon={allIcon} onSelect={() => select(null)} />
        {tree.kinds.map(({ kind, unread }) => {
          const { label, icon: KindIcon } = newsKind(source, kind);
          return <SidebarItem key={kind} id={`${source}:${kind}`} label={label} count={unread} current={current === kind} icon={<KindIcon />} onSelect={() => select(kind)} />;
        })}
      </TreeView>
    </div>
  );
}

/** A post has one source and one kind, so each post is under its source's All item and one other item. */
export function NewsNav() {
  const posts = useNewsStore((state) => state.posts);
  const tree = useMemo(() => newsTree(posts), [posts]);
  return (
    <>
      <SourceGroup source="changelog" title="Changelog" allLabel="All updates" allIcon={<GlobeIcon />} tree={tree.changelog} first />
      <SourceGroup source="blog" title="Blog" allLabel="All posts" allIcon={<BookIcon />} tree={tree.blog} />
    </>
  );
}
