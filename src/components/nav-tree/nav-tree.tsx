import { BookmarkIcon, CodeReviewIcon, EyeIcon, FlameIcon, GitPullRequestIcon, InboxIcon, IssueOpenedIcon, MentionIcon, OrganizationIcon, PeopleIcon, PersonIcon, RepoIcon, ShieldIcon } from '@primer/octicons-react';
import { Avatar, CounterLabel, TreeView } from '@primer/react';
import { SkeletonText } from '@primer/react/experimental';
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import type { AttentionCategory } from '../../ipc/bindings/AttentionCategory';
import { ATTENTION_LABELS, buildNavTree, type OwnerNode } from '../../inbox/build-nav-tree';
import { OWNER_GROUP_KEYS, sidebarShown, type SidebarShown } from '../../inbox/sidebar-rows';
import { applyPending, useInboxStore } from '../../store/inbox-store';
import { usePreferencesStore } from '../../store/preferences-store';
import { useSessionStore } from '../../store/session-store';
import { useSyncStore } from '../../store/sync-store';
import { useViewStore, type NavKey } from '../../store/view-store';
import styles from './nav-tree.module.css';

const SKELETON_LINES = 5;

const OWNER_GROUPS = [
  { key: 'viewer', title: 'Your repositories', square: false },
  { key: 'organizations', title: 'Organizations', square: true },
  { key: 'people', title: 'People', square: false },
] as const;

const ATTENTION_ICONS: Record<AttentionCategory, ReactNode> = {
  mention: <MentionIcon />,
  'team-mention': <PeopleIcon />,
  'review-requested': <EyeIcon />,
  'team-review-requested': <PeopleIcon />,
  assign: <PersonIcon />,
  'approval-requested': <CodeReviewIcon />,
  'security-alert': <ShieldIcon />,
};

/** The owner's logo, or a generic icon while there is no URL or when the image fails to load. */
function OwnerLogo({ avatarUrl, square }: { avatarUrl: string; square: boolean }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (avatarUrl === '' || failedUrl === avatarUrl) {
    return square ? <OrganizationIcon /> : <PersonIcon />;
  }
  return <Avatar src={avatarUrl} size={16} square={square} alt="" onError={() => setFailedUrl(avatarUrl)} />;
}

function navId(key: NavKey): string {
  switch (key.kind) {
    case 'inbox':
      return 'inbox';
    case 'attention':
      return key.category ? `attention:${key.category}` : 'attention';
    case 'bookmarked':
      return 'bookmarked';
    case 'authored':
      return `authored:${key.subject}`;
    case 'repo':
      return `repo:${key.repo}`;
  }
}

const ATTENTION_PARENT_ID = navId({ kind: 'attention' });

function ownerParentId(login: string): string {
  return `owner:${login}`;
}

/** The sidebar parent to expand so the row of `nav` is visible, if it has one. */
function parentIdOf(nav: NavKey, shown: SidebarShown): string | undefined {
  if (nav.kind === 'attention' && nav.category !== undefined) {
    return ATTENTION_PARENT_ID;
  }
  if (nav.kind === 'repo') {
    const owner = OWNER_GROUP_KEYS.flatMap((key) => shown.groups[key]).find((candidate) => candidate.repos.some((repo) => repo.fullName === nav.repo));
    return owner === undefined ? undefined : ownerParentId(owner.login);
  }
  return undefined;
}

/** Controlled expansion for a parent row, kept in `view-store.expandedNavParents`. */
type Expansion = { expanded: boolean; onExpandedChange: (expanded: boolean) => void };

function expansionOf(expandedNavParents: Set<string>, id: string): Expansion {
  return { expanded: expandedNavParents.has(id), onExpandedChange: (expanded) => useViewStore.getState().setNavParentExpanded(id, expanded) };
}

type NavItemProps = {
  navKey: NavKey;
  label: string;
  count: number;
  /** Wording after the count in the accessible name, such as "unread" or "total". */
  countSuffix: string;
  current: NavKey;
  icon: ReactNode;
  expansion?: Expansion;
  children?: ReactNode;
};

function NavItem({ navKey, label, count, countSuffix, current, icon, expansion, children }: NavItemProps) {
  const id = navId(navKey);
  return (
    <TreeView.Item
      id={id}
      expanded={expansion?.expanded}
      onExpandedChange={expansion?.onExpandedChange}
      // The counter is visual only; the item's name carries the count.
      aria-label={count > 0 ? `${label}, ${count} ${countSuffix}` : undefined}
      current={navId(current) === id}
      onSelect={() => useViewStore.getState().setNav(navKey)}
    >
      <TreeView.LeadingVisual>{icon}</TreeView.LeadingVisual>
      {label}
      {count > 0 ? (
        <TreeView.TrailingVisual>
          <CounterLabel>{count}</CounterLabel>
        </TreeView.TrailingVisual>
      ) : null}
      {children}
    </TreeView.Item>
  );
}

type NavParentProps = {
  id: string;
  label: string;
  count?: number;
  icon: ReactNode;
  expansion: Expansion;
  children: ReactNode;
};

/** A parent that only expands and collapses; selecting it leaves the nav unchanged. */
function NavParent({ id, label, count = 0, icon, expansion, children }: NavParentProps) {
  return (
    <TreeView.Item id={id} expanded={expansion.expanded} onExpandedChange={expansion.onExpandedChange} aria-label={count > 0 ? `${label}, ${count} unread` : undefined}>
      <TreeView.LeadingVisual>{icon}</TreeView.LeadingVisual>
      {label}
      {count > 0 ? (
        <TreeView.TrailingVisual>
          <CounterLabel>{count}</CounterLabel>
        </TreeView.TrailingVisual>
      ) : null}
      <TreeView.SubTree>{children}</TreeView.SubTree>
    </TreeView.Item>
  );
}

function OwnerGroup({ title, square, owners, current, first }: { title: string; square: boolean; owners: OwnerNode[]; current: NavKey; first: boolean }) {
  const headingId = useId();
  const expandedNavParents = useViewStore((state) => state.expandedNavParents);
  return (
    <div className={first ? styles.groupStart : undefined}>
      <h3 id={headingId} className={styles.groupHeading}>
        {title}
      </h3>
      <TreeView aria-labelledby={headingId}>
        {owners.map((owner) => (
          <NavParent key={owner.login} id={ownerParentId(owner.login)} label={owner.login} count={owner.unread} icon={<OwnerLogo avatarUrl={owner.avatarUrl} square={square} />} expansion={expansionOf(expandedNavParents, ownerParentId(owner.login))}>
            {owner.repos.map((repo) => (
              <NavItem key={repo.fullName} navKey={{ kind: 'repo', repo: repo.fullName }} label={repo.name} count={repo.unread} countSuffix="unread" current={current} icon={<RepoIcon />} />
            ))}
          </NavParent>
        ))}
      </TreeView>
    </div>
  );
}

export function NavTree() {
  const threads = useInboxStore((state) => state.threads);
  const pending = useInboxStore((state) => state.pending);
  const current = useViewStore((state) => state.nav);
  const accountLogin = useSessionStore((state) => state.session?.account?.login);
  const firstSync = useSyncStore((state) => state.syncStatus?.state === 'syncing' && state.syncStatus.lastUpdatedAt === null);

  const priorityHeadingId = useId();
  const visible = useMemo(() => applyPending(threads, pending), [threads, pending]);
  const sidebarRows = usePreferencesStore((state) => state.sidebarRows);
  const tree = useMemo(() => buildNavTree(visible, accountLogin), [visible, accountLogin]);
  const shown = useMemo(() => sidebarShown(tree, sidebarRows), [tree, sidebarRows]);
  const showSkeleton = firstSync && threads.length === 0;
  const hasPriority = shown.bookmarked || shown.yourPrs || shown.yourIssues || shown.needAttention;
  const groups = OWNER_GROUPS.filter((group) => shown.groups[group.key].length > 0);

  const expandedNavParents = useViewStore((state) => state.expandedNavParents);

  // Each selection of a list, from the sidebar or a desktop alert click, expands the list's parent so its row shows.
  // `current` is a new object per selection and stays the same across syncs, so a manual collapse lasts until the next selection.
  const currentParentId = parentIdOf(current, shown);
  useEffect(() => {
    if (currentParentId !== undefined) {
      useViewStore.getState().setNavParentExpanded(currentParentId, true);
    }
  }, [current, currentParentId]);

  return (
    <>
      <TreeView aria-label="Inbox">
        <NavItem navKey={{ kind: 'inbox' }} label="Inbox" count={tree.inboxUnread} countSuffix="unread" current={current} icon={<InboxIcon />} />
      </TreeView>
      {hasPriority ? (
        <div className={styles.groupStart}>
          <h3 id={priorityHeadingId} className={styles.groupHeading}>
            Priority
          </h3>
          <TreeView aria-labelledby={priorityHeadingId}>
            {shown.bookmarked ? <NavItem navKey={{ kind: 'bookmarked' }} label="Bookmarked" count={tree.bookmarkedUnread} countSuffix="unread" current={current} icon={<BookmarkIcon />} /> : null}
            {shown.yourPrs ? <NavItem navKey={{ kind: 'authored', subject: 'pr' }} label="Your PRs" count={tree.authored.prs} countSuffix="unread" current={current} icon={<GitPullRequestIcon />} /> : null}
            {shown.yourIssues ? <NavItem navKey={{ kind: 'authored', subject: 'issue' }} label="Your issues" count={tree.authored.issues} countSuffix="unread" current={current} icon={<IssueOpenedIcon />} /> : null}
            {shown.needAttention ? (
              <NavItem
                navKey={{ kind: 'attention' }}
                label="Need attention"
                count={tree.attention.unread}
                countSuffix="unread"
                current={current}
                icon={<FlameIcon />}
                expansion={shown.categories.length > 0 ? expansionOf(expandedNavParents, ATTENTION_PARENT_ID) : undefined}
              >
                {shown.categories.length > 0 ? (
                  <TreeView.SubTree>
                    {shown.categories.map((category) => (
                      <NavItem key={category} navKey={{ kind: 'attention', category }} label={ATTENTION_LABELS[category]} count={tree.attention.categories[category]} countSuffix="unread" current={current} icon={ATTENTION_ICONS[category]} />
                    ))}
                  </TreeView.SubTree>
                ) : null}
              </NavItem>
            ) : null}
          </TreeView>
        </div>
      ) : null}
      {showSkeleton ? (
        <div className={`${styles.skeleton} ${styles.groupStart}`} role="status" aria-busy="true" aria-label="Loading inbox">
          <SkeletonText lines={SKELETON_LINES} />
        </div>
      ) : (
        groups.map((group, index) => <OwnerGroup key={group.key} title={group.title} square={group.square} owners={shown.groups[group.key]} current={current} first={index === 0} />)
      )}
    </>
  );
}
