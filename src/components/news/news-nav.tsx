import { GlobeIcon } from '@primer/octicons-react';
import { CounterLabel, TreeView } from '@primer/react';
import { useMemo, type ReactNode } from 'react';
import { kindTree } from '../../news/select-posts';
import { useNewsStore } from '../../store/news-store';
import { useViewStore } from '../../store/view-store';
import { newsKind } from './news-kind';
import styles from './news-nav.module.css';

type KindItemProps = {
  id: string;
  label: string;
  unread: number;
  current: boolean;
  icon: ReactNode;
  first?: boolean;
  onSelect: () => void;
};

function KindItem({ id, label, unread, current, icon, first, onSelect }: KindItemProps) {
  return (
    <TreeView.Item
      id={id}
      // The counter is visual only; the item's name carries the count.
      aria-label={unread > 0 ? `${label}, ${unread} unread` : undefined}
      className={first ? styles.groupStart : undefined}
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

/** A post has one type, so each post is under one item besides All updates. */
export function NewsNav() {
  const posts = useNewsStore((state) => state.posts);
  const kind = useViewStore((state) => state.news.kind);
  const tree = useMemo(() => kindTree(posts), [posts]);
  return (
    <TreeView aria-label="News sources">
      <KindItem id="all-updates" label="All updates" unread={tree.total} current={kind === null} icon={<GlobeIcon />} onSelect={() => useViewStore.getState().setNewsKind(null)} />
      {tree.kinds.map(({ kind: name, unread }, index) => {
        const { label, icon: KindIcon } = newsKind(name);
        return <KindItem key={name} id={`kind:${name}`} label={label} unread={unread} current={kind === name} icon={<KindIcon />} first={index === 0} onSelect={() => useViewStore.getState().setNewsKind(name)} />;
      })}
    </TreeView>
  );
}
