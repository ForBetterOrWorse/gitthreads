import { InboxIcon, RepoIcon } from '@primer/octicons-react';
import { TreeView } from '@primer/react';
import { SkeletonText } from '@primer/react/experimental';
import { useMemo, type ReactNode } from 'react';
import { ATTENTION_LABELS, buildNavTree, type OwnerNode } from '../../inbox/build-nav-tree';
import { OWNER_GROUP_KEYS, sidebarShown, type OwnerGroupKey, type SidebarShown } from '../../inbox/sidebar-rows';
import { applyPending, useInboxStore } from '../../store/inbox-store';
import { usePreferencesStore } from '../../store/preferences-store';
import { useSessionStore } from '../../store/session-store';
import { PRIORITY_SECTION_ID, sectionId, useSidebarExpansionStore, type SidebarExpansion } from '../../store/sidebar-expansion-store';
import { selectLoadingInbox, useSyncStore } from '../../store/sync-store';
import { useViewStore, type NavKey } from '../../store/view-store';
import { ATTENTION_ICONS, OwnerLogo, PRIORITY_ICONS } from '../nav-icons';
import { expansionOf, useExpandAncestors, type Expansion } from '../sidebar-tree/expansion';
import { SidebarItem } from '../sidebar-tree/sidebar-item';
import { SidebarSection } from '../sidebar-tree/sidebar-section';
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
      return [];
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

type NavItemProps = {
  navKey: NavKey;
  label: string;
  count: number;
  current: NavKey;
  icon: ReactNode;
  expansion?: Expansion;
  children?: ReactNode;
};

function NavItem({ navKey, label, count, current, icon, expansion, children }: NavItemProps) {
  const id = navId(navKey);
  return (
    <SidebarItem id={id} label={label} count={count} icon={icon} current={navId(current) === id} onSelect={() => useViewStore.getState().setNav(navKey)} expansion={expansion}>
      {children}
    </SidebarItem>
  );
}

function OwnerSection({ groupKey, title, square, owners, current, expansion }: { groupKey: OwnerGroupKey; title: string; square: boolean; owners: OwnerNode[]; current: NavKey; expansion: SidebarExpansion }) {
  return (
    <SidebarSection id={sectionId(groupKey)} title={title}>
      {owners.map((owner) => (
        // An owner only expands and collapses; selecting it leaves the nav unchanged.
        <SidebarItem key={owner.login} id={ownerParentId(owner.login)} label={owner.login} count={owner.unread} icon={<OwnerLogo avatarUrl={owner.avatarUrl} square={square} />} expansion={expansionOf(expansion, ownerParentId(owner.login))}>
          <TreeView.SubTree>
            {owner.repos.map((repo) => (
              <NavItem key={repo.fullName} navKey={{ kind: 'repo', repo: repo.fullName }} label={repo.name} count={repo.unread} current={current} icon={<RepoIcon />} />
            ))}
          </TreeView.SubTree>
        </SidebarItem>
      ))}
    </SidebarSection>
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
  const hasPriority = shown.yourPrs || shown.yourIssues || shown.needAttention;
  const groups = OWNER_GROUPS.filter((group) => shown.groups[group.key].length > 0);

  // Each selection of a list, from the sidebar or a desktop alert click, expands the rows above it so its row shows.
  // `current` is a new object per selection and stays the same across syncs.
  useExpandAncestors(current, ancestorIdsOf(current, shown));

  return (
    <>
      <TreeView aria-label="Lists">
        <NavItem navKey={{ kind: 'inbox' }} label="Inbox" count={tree.inboxUnread} current={current} icon={<InboxIcon />} />
        {shown.bookmarked ? <NavItem navKey={{ kind: 'bookmarked' }} label="Bookmarked" count={tree.bookmarkedUnread} current={current} icon={PRIORITY_ICONS['bookmarked']} /> : null}
        {hasPriority ? (
          <SidebarSection id={PRIORITY_SECTION_ID} title="Priority">
            {shown.yourPrs ? <NavItem navKey={{ kind: 'authored', subject: 'pr' }} label="Your PRs" count={tree.authored.prs} current={current} icon={PRIORITY_ICONS['your-prs']} /> : null}
            {shown.yourIssues ? <NavItem navKey={{ kind: 'authored', subject: 'issue' }} label="Your issues" count={tree.authored.issues} current={current} icon={PRIORITY_ICONS['your-issues']} /> : null}
            {shown.needAttention ? (
              <NavItem
                navKey={{ kind: 'attention' }}
                label="Need attention"
                count={tree.attention.unread}

                current={current}
                icon={PRIORITY_ICONS['need-attention']}
                expansion={shown.categories.length > 0 ? expansionOf(expansion, ATTENTION_PARENT_ID) : undefined}
              >
                {shown.categories.length > 0 ? (
                  <TreeView.SubTree>
                    {shown.categories.map((category) => (
                      <NavItem key={category} navKey={{ kind: 'attention', category }} label={ATTENTION_LABELS[category]} count={tree.attention.categories[category]} current={current} icon={ATTENTION_ICONS[category]} />
                    ))}
                  </TreeView.SubTree>
                ) : null}
              </NavItem>
            ) : null}
          </SidebarSection>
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
