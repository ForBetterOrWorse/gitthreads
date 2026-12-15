import { AlertIcon, ArrowLeftIcon, FileDiffIcon, GlobeIcon, MegaphoneIcon, SparkleFillIcon, TagIcon, type Icon } from '@primer/octicons-react';
import { CounterLabel, Heading, IconButton, Stack, TreeView } from '@primer/react';
import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { kindTree } from '../../changelog/select-posts';
import { useChangelogStore } from '../../store/changelog-store';
import { useViewStore } from '../../store/view-store';
import styles from './changelog-nav.module.css';

/** GitHub's tab names and icons for the types it publishes. Another type shows its own name with a tag. */
const KIND_ITEMS: Record<string, { label: string; icon: Icon }> = {
  Release: { label: 'New releases', icon: SparkleFillIcon },
  Improvement: { label: 'Improvements', icon: FileDiffIcon },
  Announcement: { label: 'Announcements', icon: MegaphoneIcon },
  Retired: { label: 'Retired', icon: AlertIcon },
};

type KindItemProps = {
  id: string;
  label: string;
  unread: number;
  current: boolean;
  icon: ReactNode;
  onSelect: () => void;
};

function KindItem({ id, label, unread, current, icon, onSelect }: KindItemProps) {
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

/** The changelog's left pane: a way back to the inbox and the post types. A post has one type, so each post is under one item besides All updates. */
export function ChangelogNav() {
  const posts = useChangelogStore((state) => state.posts);
  const kind = useViewStore((state) => state.changelog.kind);
  const tree = useMemo(() => kindTree(posts), [posts]);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // The inbox that held focus is hidden behind this screen, so focus starts at its heading.
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  return (
    <Stack direction="vertical" gap="condensed">
      <Stack direction="horizontal" align="center" gap="condensed">
        <IconButton icon={ArrowLeftIcon} aria-label="Back to inbox" variant="invisible" onClick={() => useViewStore.getState().closeChangelog()} />
        <Heading as="h1" variant="medium" ref={headingRef} tabIndex={-1} className={styles.heading}>
          GitHub changelog
        </Heading>
      </Stack>
      <TreeView aria-label="Post types">
        <KindItem id="all-updates" label="All updates" unread={tree.total} current={kind === null} icon={<GlobeIcon />} onSelect={() => useViewStore.getState().setChangelogKind(null)} />
        {tree.kinds.map(({ kind: name, unread }) => {
          const { label, icon: KindIcon } = KIND_ITEMS[name] ?? { label: name, icon: TagIcon };
          return <KindItem key={name} id={`kind:${name}`} label={label} unread={unread} current={kind === name} icon={<KindIcon />} onSelect={() => useViewStore.getState().setChangelogKind(name)} />;
        })}
      </TreeView>
    </Stack>
  );
}
