import { GlobeIcon } from '@primer/octicons-react';
import { CounterLabel, TreeView } from '@primer/react';
import { useMemo, type ReactNode } from 'react';
import { kindTree } from '../../changelog/select-posts';
import { useChangelogStore } from '../../store/changelog-store';
import { useViewStore } from '../../store/view-store';
import { changelogKind } from './changelog-kind';
import styles from './changelog-nav.module.css';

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
export function ChangelogNav() {
  const posts = useChangelogStore((state) => state.posts);
  const kind = useViewStore((state) => state.changelog.kind);
  const tree = useMemo(() => kindTree(posts), [posts]);
  return (
    <TreeView aria-label="Post types">
      <KindItem id="all-updates" label="All updates" unread={tree.total} current={kind === null} icon={<GlobeIcon />} onSelect={() => useViewStore.getState().setChangelogKind(null)} />
      {tree.kinds.map(({ kind: name, unread }, index) => {
        const { label, icon: KindIcon } = changelogKind(name);
        return <KindItem key={name} id={`kind:${name}`} label={label} unread={unread} current={kind === name} icon={<KindIcon />} first={index === 0} onSelect={() => useViewStore.getState().setChangelogKind(name)} />;
      })}
    </TreeView>
  );
}
