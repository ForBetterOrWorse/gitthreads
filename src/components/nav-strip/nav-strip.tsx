import { InboxIcon, OrganizationIcon, PeopleIcon, RepoIcon } from '@primer/octicons-react';
import { ActionList } from '@primer/react';
import type { ElementType } from 'react';
import { ATTENTION_LABELS } from '../../inbox/build-nav-tree';
import { useViewStore, type NavKey } from '../../store/view-store';
import { PRIORITY_ICONS } from '../nav-icons';
import type { CountNoun } from './count-name';
import { NavStripButton } from './nav-strip-button';
import { NavStripMenuButton, NavStripMenuItem } from './nav-strip-menu-button';
import { NavToolbar } from './nav-toolbar';
import { navId, OWNER_GROUPS, useSidebarLists } from './sidebar-lists';

const ICONS = {
  bookmarked: () => PRIORITY_ICONS['bookmarked'],
  reminders: () => PRIORITY_ICONS.reminders,
  done: () => PRIORITY_ICONS.done,
  yourPrs: () => PRIORITY_ICONS['your-prs'],
  yourIssues: () => PRIORITY_ICONS['your-issues'],
  needAttention: () => PRIORITY_ICONS['need-attention'],
  viewer: RepoIcon,
  organizations: OrganizationIcon,
  people: PeopleIcon,
};

/** The collapsed inbox sidebar: the sidebar's lists as icon buttons, with a menu for Need attention's categories and one per group of repositories. */
export function NavStrip() {
  const current = useViewStore((state) => state.nav);
  const { tree, shown } = useSidebarLists();

  function listButton(navKey: NavKey, label: string, count: number, icon: ElementType, countNoun?: CountNoun) {
    return <NavStripButton label={label} count={count} countNoun={countNoun} icon={icon} current={navId(current) === navId(navKey)} onClick={() => useViewStore.getState().openList(navKey)} />;
  }

  function attentionItem(navKey: NavKey, label: string, count: number) {
    return <NavStripMenuItem key={navId(navKey)} label={label} count={count} selected={navId(current) === navId(navKey)} onSelect={() => useViewStore.getState().openList(navKey)} />;
  }

  return (
    <NavToolbar label="Lists">
      {listButton({ kind: 'inbox' }, 'Inbox', tree.inboxUnread, InboxIcon)}
      {shown.bookmarked ? listButton({ kind: 'bookmarked' }, 'Bookmarked', tree.bookmarkedUnread, ICONS.bookmarked) : null}
      {shown.reminders ? listButton({ kind: 'reminders' }, 'Reminders', tree.remindersDue, ICONS.reminders, 'due') : null}
      {shown.done ? listButton({ kind: 'done' }, 'Done', 0, ICONS.done) : null}
      {shown.yourPrs ? listButton({ kind: 'authored', subject: 'pr' }, 'Your PRs', tree.authored.prs, ICONS.yourPrs) : null}
      {shown.yourIssues ? listButton({ kind: 'authored', subject: 'issue' }, 'Your issues', tree.authored.issues, ICONS.yourIssues) : null}
      {shown.needAttention ? (
        <NavStripMenuButton label="Need attention" count={tree.attention.unread} icon={ICONS.needAttention} current={current.kind === 'attention'}>
          <ActionList.Group>
            <ActionList.GroupHeading>Need attention</ActionList.GroupHeading>
            {attentionItem({ kind: 'attention' }, 'All items', tree.attention.unread)}
            {shown.categories.map((category) => attentionItem({ kind: 'attention', category }, ATTENTION_LABELS[category], tree.attention.categories[category]))}
          </ActionList.Group>
        </NavStripMenuButton>
      ) : null}
      {OWNER_GROUPS.map((group) => {
        // An owner whose repositories are all turned off would head an empty part of the menu.
        const owners = shown.groups[group.key].filter((owner) => owner.repos.length > 0);
        if (owners.length === 0) {
          return null;
        }
        return (
          <NavStripMenuButton
            key={group.key}
            label={group.title}
            count={shown.groups[group.key].reduce((total, owner) => total + owner.unread, 0)}
            icon={ICONS[group.key]}
            current={current.kind === 'repo' && owners.some((owner) => owner.repos.some((repo) => repo.fullName === current.repo))}
          >
            {owners.map((owner) => (
              <ActionList.Group key={owner.login}>
                <ActionList.GroupHeading>{owner.login}</ActionList.GroupHeading>
                {owner.repos.map((repo) => (
                  <NavStripMenuItem
                    key={repo.fullName}
                    label={repo.name}
                    count={repo.unread}
                    selected={current.kind === 'repo' && current.repo === repo.fullName}
                    onSelect={() => useViewStore.getState().openList({ kind: 'repo', repo: repo.fullName })}
                  />
                ))}
              </ActionList.Group>
            ))}
          </NavStripMenuButton>
        );
      })}
    </NavToolbar>
  );
}
