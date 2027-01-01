import type { AlertScope } from '../ipc/bindings/AlertScope';
import type { AttentionCategory } from '../ipc/bindings/AttentionCategory';
import { isSidebarRowOn, type SidebarRows } from '../store/preferences-store';
import type { NavKey } from '../store/view-store';
import { ATTENTION_ORDER, type NavTree, type OwnerNode } from './build-nav-tree';
import { countsTowardUnread } from './home-of';
import { ruleId } from './rule-id';

/**
 * The rows the sidebar draws. An owner and Need attention count only their rows that are On, because neither has a list
 * where the user could find the rest. Every other count stays in the unfiltered `NavTree`, so turning a row off doesn't change it.
 */
export type SidebarShown = {
  bookmarked: boolean;
  /** Shown while any thread has a reminder. Settings has no switch for it. */
  reminders: boolean;
  done: boolean;
  yourPrs: boolean;
  yourIssues: boolean;
  needAttention: boolean;
  /** Empty while Need attention is Off. */
  categories: AttentionCategory[];
  /** Unread items of `categories`, leaving out those that never count. */
  needAttentionUnread: number;
  /** Empty while Repositories is Off. */
  owners: OwnerNode[];
};

export function isOn(rows: SidebarRows, scope: AlertScope, key: string): boolean {
  return isSidebarRowOn(rows, ruleId(scope, key));
}

function shownOwners(rows: SidebarRows, owners: OwnerNode[]): OwnerNode[] {
  if (!isOn(rows, 'group', 'repositories')) {
    return [];
  }
  return owners
    .filter((owner) => isOn(rows, 'owner', owner.login))
    .map((owner) => {
      const repos = owner.repos.filter((repo) => isOn(rows, 'repo', repo.fullName));
      return { ...owner, repos, unread: repos.reduce((total, repo) => total + repo.unread, 0) };
    });
}

/** The Need attention categories that are On. None while Need attention is Off. */
export function shownCategories(rows: SidebarRows): AttentionCategory[] {
  return isOn(rows, 'group', 'need-attention') ? ATTENTION_ORDER.filter((category) => isOn(rows, 'category', category)) : [];
}

export function sidebarShown(tree: NavTree, rows: SidebarRows): SidebarShown {
  const categories = shownCategories(rows);
  return {
    bookmarked: isOn(rows, 'group', 'bookmarked'),
    reminders: tree.hasReminders,
    done: isOn(rows, 'group', 'done'),
    yourPrs: isOn(rows, 'group', 'your-prs'),
    yourIssues: isOn(rows, 'group', 'your-issues'),
    needAttention: isOn(rows, 'group', 'need-attention'),
    categories,
    needAttentionUnread: categories.filter((category) => countsTowardUnread({ category, unread: true })).reduce((total, category) => total + tree.attention.categories[category], 0),
    owners: shownOwners(rows, tree.owners),
  };
}

/** Whether the sidebar has a row for `nav`. A row under an Off parent is not shown. Inbox always is. */
export function isNavShown(nav: NavKey, tree: NavTree, rows: SidebarRows): boolean {
  switch (nav.kind) {
    case 'inbox':
      return true;
    case 'bookmarked':
      return isOn(rows, 'group', 'bookmarked');
    case 'reminders':
      return tree.hasReminders;
    case 'done':
      return isOn(rows, 'group', 'done');
    case 'authored':
      return isOn(rows, 'group', nav.subject === 'pr' ? 'your-prs' : 'your-issues');
    case 'attention':
      return isOn(rows, 'group', 'need-attention') && (nav.category === undefined || isOn(rows, 'category', nav.category));
    case 'repo':
      return isOn(rows, 'group', 'repositories') && isOn(rows, 'owner', nav.repo.split('/')[0]) && isOn(rows, 'repo', nav.repo);
  }
}
