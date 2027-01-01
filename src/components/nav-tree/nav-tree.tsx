import { InboxIcon, RepoIcon } from '@primer/octicons-react';
import { TreeView } from '@primer/react';
import { SkeletonText } from '@primer/react/experimental';
import type { ReactNode } from 'react';
import { ATTENTION_LABELS, type OwnerNode } from '../../inbox/build-nav-tree';
import type { SidebarShown } from '../../inbox/sidebar-rows';
import { useSidebarExpansionStore, type SidebarExpansion } from '../../store/sidebar-expansion-store';
import { selectLoadingInbox, useSyncStore } from '../../store/sync-store';
import { useViewStore, type NavKey } from '../../store/view-store';
import { ATTENTION_ICONS, OwnerLogo, PRIORITY_ICONS } from '../nav-icons';
import type { CountNoun } from '../nav-strip/count-name';
import { navId, PRIORITY_TITLE, REPOSITORIES_TITLE, useSidebarLists } from '../nav-strip/sidebar-lists';
import { expansionOf, useExpandAncestors, type Expansion } from '../sidebar-tree/expansion';
import { SidebarGroup } from '../sidebar-tree/sidebar-group';
import { SidebarItem } from '../sidebar-tree/sidebar-item';
import styles from './nav-tree.module.css';

const SKELETON_LINES = 5;

const ATTENTION_PARENT_ID = navId({ kind: 'attention' });

function ownerParentId(login: string): string {
  return `owner:${login}`;
}

/** The sidebar rows to expand so the row of `nav` is visible, outermost first. */
function ancestorIdsOf(nav: NavKey, shown: SidebarShown): string[] {
  switch (nav.kind) {
    case 'inbox':
    case 'bookmarked':
    case 'reminders':
    case 'done':
    case 'authored':
      return [];
    case 'attention':
      return nav.category === undefined ? [] : [ATTENTION_PARENT_ID];
    case 'repo': {
      const owner = shown.owners.find((candidate) => candidate.repos.some((repo) => repo.fullName === nav.repo));
      return owner === undefined ? [] : [ownerParentId(owner.login)];
    }
  }
}

type NavItemProps = {
  navKey: NavKey;
  label: string;
  count: number;
  countNoun?: CountNoun;
  current: NavKey;
  icon: ReactNode;
  expansion?: Expansion;
  children?: ReactNode;
};

function NavItem({ navKey, label, count, countNoun, current, icon, expansion, children }: NavItemProps) {
  const id = navId(navKey);
  return (
    <SidebarItem id={id} label={label} count={count} countNoun={countNoun} icon={icon} current={navId(current) === id} onSelect={() => useViewStore.getState().openList(navKey)} expansion={expansion}>
      {children}
    </SidebarItem>
  );
}

/** An owner only expands and collapses; selecting it leaves the nav unchanged. */
function OwnerItem({ owner, current, expansion }: { owner: OwnerNode; current: NavKey; expansion: SidebarExpansion }) {
  const id = ownerParentId(owner.login);
  return (
    <SidebarItem id={id} label={owner.login} count={owner.unread} icon={<OwnerLogo avatarUrl={owner.avatarUrl} square={owner.square} />} expansion={expansionOf(expansion, id)}>
      <TreeView.SubTree>
        {owner.repos.map((repo) => (
          <NavItem key={repo.fullName} navKey={{ kind: 'repo', repo: repo.fullName }} label={repo.name} count={repo.unread} current={current} icon={<RepoIcon />} />
        ))}
      </TreeView.SubTree>
    </SidebarItem>
  );
}

export function NavTree() {
  const current = useViewStore((state) => state.nav);
  const firstSync = useSyncStore(selectLoadingInbox);
  const expansion = useSidebarExpansionStore((state) => state.expansion);
  const { threads, tree, shown } = useSidebarLists();
  const showSkeleton = firstSync && threads.length === 0;
  const hasPriority = shown.yourPrs || shown.yourIssues || shown.needAttention;

  // Each selection of a list, from the sidebar or a desktop alert click, expands the rows above it so its row shows.
  // `current` is a new object per selection and stays the same across syncs.
  useExpandAncestors(current, ancestorIdsOf(current, shown));

  return (
    <>
      <TreeView aria-label="Lists">
        <NavItem navKey={{ kind: 'inbox' }} label="Inbox" count={tree.inboxUnread} current={current} icon={<InboxIcon />} />
        {shown.bookmarked ? <NavItem navKey={{ kind: 'bookmarked' }} label="Bookmarked" count={tree.bookmarkedUnread} current={current} icon={PRIORITY_ICONS['bookmarked']} /> : null}
        {shown.reminders ? <NavItem navKey={{ kind: 'reminders' }} label="Reminders" count={tree.remindersDue} countNoun="due" current={current} icon={PRIORITY_ICONS.reminders} /> : null}
        {shown.done ? <NavItem navKey={{ kind: 'done' }} label="Done" count={0} current={current} icon={PRIORITY_ICONS.done} /> : null}
        {hasPriority ? (
          <SidebarGroup title={PRIORITY_TITLE}>
            {shown.yourPrs ? <NavItem navKey={{ kind: 'authored', subject: 'pr' }} label="Your PRs" count={tree.authored.prs} current={current} icon={PRIORITY_ICONS['your-prs']} /> : null}
            {shown.yourIssues ? <NavItem navKey={{ kind: 'authored', subject: 'issue' }} label="Your issues" count={tree.authored.issues} current={current} icon={PRIORITY_ICONS['your-issues']} /> : null}
            {shown.needAttention ? (
              <NavItem
                navKey={{ kind: 'attention' }}
                label="Need attention"
                count={shown.needAttentionUnread}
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
          </SidebarGroup>
        ) : null}
        {shown.owners.length > 0 ? (
          <SidebarGroup title={REPOSITORIES_TITLE}>
            {shown.owners.map((owner) => (
              <OwnerItem key={owner.login} owner={owner} current={current} expansion={expansion} />
            ))}
          </SidebarGroup>
        ) : null}
      </TreeView>
      {showSkeleton ? (
        <div className={styles.skeleton} role="status" aria-busy="true" aria-label="Loading inbox">
          <SkeletonText lines={SKELETON_LINES} />
        </div>
      ) : null}
    </>
  );
}
