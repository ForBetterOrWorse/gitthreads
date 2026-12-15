import { BookIcon, GlobeIcon } from '@primer/octicons-react';
import { CounterLabel, TreeView } from '@primer/react';
import { useId, useMemo, type ReactNode } from 'react';
import type { Source } from '../../ipc/bindings/Source';
import { newsTree, type SourceTree } from '../../news/select-posts';
import { useNewsStore } from '../../store/news-store';
import { useViewStore } from '../../store/view-store';
import navStyles from '../nav-tree/nav-tree.module.css';
import { newsKind } from './news-kind';

type ScopeItemProps = {
  id: string;
  label: string;
  unread: number;
  current: boolean;
  icon: ReactNode;
  onSelect: () => void;
};

function ScopeItem({ id, label, unread, current, icon, onSelect }: ScopeItemProps) {
  return (
    <TreeView.Item
      id={id}
      // The counter is visual only; the item's name carries the count.
      aria-label={unread > 0 ? `${label}, ${unread} unread` : undefined}
      current={current}
      onSelect={onSelect}
    >
      <TreeView.LeadingVisual>{icon}</TreeView.LeadingVisual>
      {label}
      {unread > 0 ? (
        <TreeView.TrailingVisual>
          <CounterLabel>{unread}</CounterLabel>
        </TreeView.TrailingVisual>
      ) : null}
    </TreeView.Item>
  );
}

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
    <div className={first ? undefined : navStyles.groupStart}>
      <h3 id={headingId} className={navStyles.groupHeading}>
        {title}
      </h3>
      <TreeView aria-labelledby={headingId}>
        <ScopeItem id={`${source}:all`} label={allLabel} unread={tree.total} current={current === null} icon={allIcon} onSelect={() => select(null)} />
        {tree.kinds.map(({ kind, unread }) => {
          const { label, icon: KindIcon } = newsKind(source, kind);
          return <ScopeItem key={kind} id={`${source}:${kind}`} label={label} unread={unread} current={current === kind} icon={<KindIcon />} onSelect={() => select(kind)} />;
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
