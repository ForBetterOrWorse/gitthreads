import type { AlertScope } from '../ipc/bindings/AlertScope';
import type { AttentionCategory } from '../ipc/bindings/AttentionCategory';
import { isSidebarRowOn, type SidebarRows } from '../store/preferences-store';
import type { NavKey } from '../store/view-store';
import { ATTENTION_ORDER, type NavTree, type OwnerNode } from './build-nav-tree';
import { ruleId } from './rule-id';

export type OwnerGroupKey = keyof NavTree['groups'];

export const OWNER_GROUP_KEYS: readonly OwnerGroupKey[] = ['viewer', 'organizations', 'people'];

/** The rows the sidebar draws. Counts stay in the unfiltered `NavTree`, so turning a row off never changes a number. */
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
  /** A group is empty when it is Off or when every owner in it is Off. */
  groups: NavTree['groups'];
};

function isOn(rows: SidebarRows, scope: AlertScope, key: string): boolean {
  return isSidebarRowOn(rows, ruleId(scope, key));
}

function shownOwners(rows: SidebarRows, groupKey: OwnerGroupKey, owners: OwnerNode[]): OwnerNode[] {
  if (!isOn(rows, 'group', groupKey)) {
    return [];
  }
  return owners.filter((owner) => isOn(rows, 'owner', owner.login)).map((owner) => ({ ...owner, repos: owner.repos.filter((repo) => isOn(rows, 'repo', repo.fullName)) }));
}

export function sidebarShown(tree: NavTree, rows: SidebarRows): SidebarShown {
  const needAttention = isOn(rows, 'group', 'need-attention');
  return {
    bookmarked: isOn(rows, 'group', 'bookmarked'),
    reminders: tree.hasReminders,
    done: isOn(rows, 'group', 'done'),
    yourPrs: isOn(rows, 'group', 'your-prs'),
    yourIssues: isOn(rows, 'group', 'your-issues'),
    needAttention,
    categories: needAttention ? ATTENTION_ORDER.filter((category) => isOn(rows, 'category', category)) : [],
    groups: {
      viewer: shownOwners(rows, 'viewer', tree.groups.viewer),
      organizations: shownOwners(rows, 'organizations', tree.groups.organizations),
      people: shownOwners(rows, 'people', tree.groups.people),
    },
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
    case 'repo': {
      const repoKey = nav.repo.toLowerCase();
      for (const groupKey of OWNER_GROUP_KEYS) {
        const owner = tree.groups[groupKey].find((candidate) => candidate.repos.some((repo) => repo.fullName.toLowerCase() === repoKey));
        if (owner !== undefined) {
          return isOn(rows, 'group', groupKey) && isOn(rows, 'owner', owner.login) && isOn(rows, 'repo', nav.repo);
        }
      }
      // A repo with no threads left is in no group, so only its own switch and its owner's apply.
      return isOn(rows, 'owner', nav.repo.split('/')[0]) && isOn(rows, 'repo', nav.repo);
    }
  }
}
