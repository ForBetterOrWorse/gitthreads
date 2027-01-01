import { InboxIcon, RepoIcon } from '@primer/octicons-react';
import { ActionList } from '@primer/react';
import type { ElementType } from 'react';
import { ATTENTION_LABELS, type RepoNode } from '../../inbox/build-nav-tree';
import { useViewStore, type NavKey } from '../../store/view-store';
import { PRIORITY_ICONS } from '../nav-icons';
import type { CountNoun } from './count-name';
import { NavStripButton } from './nav-strip-button';
import { NavStripGroup } from './nav-strip-group';
import { NavStripMenuButton, NavStripMenuItem } from './nav-strip-menu-button';
import { NavToolbar } from './nav-toolbar';
import { navId, PRIORITY_TITLE, REPOSITORIES_TITLE, useSidebarLists } from './sidebar-lists';

const ICONS = {
  bookmarked: () => PRIORITY_ICONS['bookmarked'],
  reminders: () => PRIORITY_ICONS.reminders,
  done: () => PRIORITY_ICONS.done,
  yourPrs: () => PRIORITY_ICONS['your-prs'],
  yourIssues: () => PRIORITY_ICONS['your-issues'],
  needAttention: () => PRIORITY_ICONS['need-attention'],
};

/** The collapsed inbox sidebar: the sidebar's lists as icon buttons, with a menu for Need attention's categories and one for the repositories under their owners. */
export function NavStrip() {
  const current = useViewStore((state) => state.nav);
  const { tree, shown } = useSidebarLists();
  // An owner whose repositories are all turned off would head an empty part of the menu.
  const owners = shown.owners.filter((owner) => owner.repos.length > 0);
  const isCurrentRepo = (repo: RepoNode) => current.kind === 'repo' && current.repo === repo.fullName;

  function listButton(navKey: NavKey, label: string, count: number, icon: ElementType, countNoun?: CountNoun) {
    return <NavStripButton label={label} count={count} countNoun={countNoun} icon={icon} current={navId(current) === navId(navKey)} onClick={() => useViewStore.getState().openList(navKey)} />;
  }

  function menuItem(navKey: NavKey, label: string, count: number) {
    return <NavStripMenuItem key={navId(navKey)} label={label} count={count} selected={navId(current) === navId(navKey)} onSelect={() => useViewStore.getState().openList(navKey)} />;
  }

  return (
    <NavToolbar label="Lists" gap="spacious">
      <NavStripGroup>
        {listButton({ kind: 'inbox' }, 'Inbox', tree.inboxUnread, InboxIcon)}
        {shown.bookmarked ? listButton({ kind: 'bookmarked' }, 'Bookmarked', tree.bookmarkedUnread, ICONS.bookmarked) : null}
        {shown.reminders ? listButton({ kind: 'reminders' }, 'Reminders', tree.remindersDue, ICONS.reminders, 'due') : null}
        {shown.done ? listButton({ kind: 'done' }, 'Done', 0, ICONS.done) : null}
      </NavStripGroup>
      {shown.yourPrs || shown.yourIssues || shown.needAttention ? (
        <NavStripGroup label={PRIORITY_TITLE}>
          {shown.yourPrs ? listButton({ kind: 'authored', subject: 'pr' }, 'Your PRs', tree.authored.prs, ICONS.yourPrs) : null}
          {shown.yourIssues ? listButton({ kind: 'authored', subject: 'issue' }, 'Your issues', tree.authored.issues, ICONS.yourIssues) : null}
          {shown.needAttention ? (
            <NavStripMenuButton label="Need attention" count={shown.needAttentionUnread} icon={ICONS.needAttention} current={current.kind === 'attention'}>
              <ActionList.Group>
                <ActionList.GroupHeading>Need attention</ActionList.GroupHeading>
                {menuItem({ kind: 'attention' }, 'All items', shown.needAttentionUnread)}
                {shown.categories.map((category) => menuItem({ kind: 'attention', category }, ATTENTION_LABELS[category], tree.attention.categories[category]))}
              </ActionList.Group>
            </NavStripMenuButton>
          ) : null}
        </NavStripGroup>
      ) : null}
      {owners.length > 0 ? (
        <NavStripGroup label={REPOSITORIES_TITLE}>
          <NavStripMenuButton label={REPOSITORIES_TITLE} count={shown.owners.reduce((total, owner) => total + owner.unread, 0)} icon={RepoIcon} current={owners.some((owner) => owner.repos.some(isCurrentRepo))}>
            {owners.map((owner) => (
              <ActionList.Group key={owner.login}>
                <ActionList.GroupHeading>{owner.login}</ActionList.GroupHeading>
                {owner.repos.map((repo) => menuItem({ kind: 'repo', repo: repo.fullName }, repo.name, repo.unread))}
              </ActionList.Group>
            ))}
          </NavStripMenuButton>
        </NavStripGroup>
      ) : null}
    </NavToolbar>
  );
}
