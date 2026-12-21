import { InboxIcon, RepoIcon } from '@primer/octicons-react';
import { CounterLabel, TreeView } from '@primer/react';
import { SkeletonText } from '@primer/react/experimental';
import { useEffect, useMemo, type ReactNode } from 'react';
import { ATTENTION_LABELS, buildNavTree, type OwnerNode } from '../../inbox/build-nav-tree';
import { OWNER_GROUP_KEYS, sidebarShown, type OwnerGroupKey, type SidebarShown } from '../../inbox/sidebar-rows';
import { applyPending, useInboxStore } from '../../store/inbox-store';
import { usePreferencesStore } from '../../store/preferences-store';
import { useSessionStore } from '../../store/session-store';
import { isNavParentExpanded, PRIORITY_SECTION_ID, sectionId, useSidebarExpansionStore, type SidebarExpansion } from '../../store/sidebar-expansion-store';
import { selectLoadingInbox, useSyncStore } from '../../store/sync-store';
import { useViewStore, type NavKey } from '../../store/view-store';
import { ATTENTION_ICONS, OwnerLogo, PRIORITY_ICONS } from '../nav-icons';
import styles from './nav-tree.module.css';

const SKELETON_LINES = 5;

const OWNER_GROUPS: readonly { key: OwnerGroupKey; title: string; square: boolean }[] = [
  { key: 'viewer', title: 'Your repositories', square: false },
  { key: 'organizations', title: 'Organizations', square: true },
  { key: 'people', title: 'People', square: false },
];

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

/** The sidebar rows to expand so the row of `nav` is visible, outermost first. */
function ancestorIdsOf(nav: NavKey, shown: SidebarShown): string[] {
  switch (nav.kind) {
    case 'inbox':
      return [];
    case 'bookmarked':
    case 'authored':
      return [PRIORITY_SECTION_ID];
    case 'attention':
      return nav.category === undefined ? [PRIORITY_SECTION_ID] : [PRIORITY_SECTION_ID, ATTENTION_PARENT_ID];
    case 'repo':
      for (const groupKey of OWNER_GROUP_KEYS) {
        const owner = shown.groups[groupKey].find((candidate) => candidate.repos.some((repo) => repo.fullName === nav.repo));
        if (owner !== undefined) {
          return [sectionId(groupKey), ownerParentId(owner.login)];
        }
      }
      return [];
  }
}

/** Controlled expansion for a parent row, saved across launches by the sidebar expansion store. */
type Expansion = { expanded: boolean; onExpandedChange: (expanded: boolean) => void };

function expansionOf(expansion: SidebarExpansion, id: string): Expansion {
  return { expanded: isNavParentExpanded(expansion, id), onExpandedChange: (expanded) => useSidebarExpansionStore.getState().setNavParentExpanded(id, expanded) };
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

/** A top-level row that names a part of the sidebar and folds it, like a section of a desktop app's sidebar. */
function NavSection({ id, title, expansion, children }: { id: string; title: string; expansion: SidebarExpansion; children: ReactNode }) {
  const { expanded, onExpandedChange } = expansionOf(expansion, id);
  return (
    <TreeView.Item id={id} className={styles.section} expanded={expanded} onExpandedChange={onExpandedChange}>
      <span className={styles.sectionTitle}>{title}</span>
      <TreeView.SubTree>{children}</TreeView.SubTree>
    </TreeView.Item>
  );
}

function OwnerSection({ groupKey, title, square, owners, current, expansion }: { groupKey: OwnerGroupKey; title: string; square: boolean; owners: OwnerNode[]; current: NavKey; expansion: SidebarExpansion }) {
  return (
    <NavSection id={sectionId(groupKey)} title={title} expansion={expansion}>
      {owners.map((owner) => (
        <NavParent key={owner.login} id={ownerParentId(owner.login)} label={owner.login} count={owner.unread} icon={<OwnerLogo avatarUrl={owner.avatarUrl} square={square} />} expansion={expansionOf(expansion, ownerParentId(owner.login))}>
          {owner.repos.map((repo) => (
            <NavItem key={repo.fullName} navKey={{ kind: 'repo', repo: repo.fullName }} label={repo.name} count={repo.unread} countSuffix="unread" current={current} icon={<RepoIcon />} />
          ))}
        </NavParent>
      ))}
    </NavSection>
  );
}

export function NavTree() {
  const threads = useInboxStore((state) => state.threads);
  const pending = useInboxStore((state) => state.pending);
  const current = useViewStore((state) => state.nav);
  const accountLogin = useSessionStore((state) => state.session?.account?.login);
  const firstSync = useSyncStore(selectLoadingInbox);
  const expansion = useSidebarExpansionStore((state) => state.expansion);

  const visible = useMemo(() => applyPending(threads, pending), [threads, pending]);
  const sidebarRows = usePreferencesStore((state) => state.sidebarRows);
  const tree = useMemo(() => buildNavTree(visible, accountLogin), [visible, accountLogin]);
  const shown = useMemo(() => sidebarShown(tree, sidebarRows), [tree, sidebarRows]);
  const showSkeleton = firstSync && threads.length === 0;
  const hasPriority = shown.bookmarked || shown.yourPrs || shown.yourIssues || shown.needAttention;
  const groups = OWNER_GROUPS.filter((group) => shown.groups[group.key].length > 0);

  // Each selection of a list, from the sidebar or a desktop alert click, expands the rows above it so its row shows.
  // `current` is a new object per selection and stays the same across syncs, so a manual collapse lasts until the next selection.
  // The ids are joined into one string so a sync that rebuilds `shown` without moving the row doesn't run the effect again.
  const ancestorIds = ancestorIdsOf(current, shown).join(' ');
  useEffect(() => {
    for (const id of ancestorIds.split(' ').filter(Boolean)) {
      useSidebarExpansionStore.getState().setNavParentExpanded(id, true);
    }
  }, [current, ancestorIds]);

  return (
    <>
      <TreeView aria-label="Lists">
        <NavItem navKey={{ kind: 'inbox' }} label="Inbox" count={tree.inboxUnread} countSuffix="unread" current={current} icon={<InboxIcon />} />
        {hasPriority ? (
          <NavSection id={PRIORITY_SECTION_ID} title="Priority" expansion={expansion}>
            {shown.bookmarked ? <NavItem navKey={{ kind: 'bookmarked' }} label="Bookmarked" count={tree.bookmarkedUnread} countSuffix="unread" current={current} icon={PRIORITY_ICONS['bookmarked']} /> : null}
            {shown.yourPrs ? <NavItem navKey={{ kind: 'authored', subject: 'pr' }} label="Your PRs" count={tree.authored.prs} countSuffix="unread" current={current} icon={PRIORITY_ICONS['your-prs']} /> : null}
            {shown.yourIssues ? <NavItem navKey={{ kind: 'authored', subject: 'issue' }} label="Your issues" count={tree.authored.issues} countSuffix="unread" current={current} icon={PRIORITY_ICONS['your-issues']} /> : null}
            {shown.needAttention ? (
              <NavItem
                navKey={{ kind: 'attention' }}
                label="Need attention"
                count={tree.attention.unread}
                countSuffix="unread"
                current={current}
                icon={PRIORITY_ICONS['need-attention']}
                expansion={shown.categories.length > 0 ? expansionOf(expansion, ATTENTION_PARENT_ID) : undefined}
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
          </NavSection>
        ) : null}
        {groups.map((group) => (
          <OwnerSection key={group.key} groupKey={group.key} title={group.title} square={group.square} owners={shown.groups[group.key]} current={current} expansion={expansion} />
        ))}
      </TreeView>
      {showSkeleton ? (
        <div className={styles.skeleton} role="status" aria-busy="true" aria-label="Loading inbox">
          <SkeletonText lines={SKELETON_LINES} />
        </div>
      ) : null}
    </>
  );
}
