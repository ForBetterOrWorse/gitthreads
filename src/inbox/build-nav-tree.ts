import type { AttentionCategory } from '../ipc/bindings/AttentionCategory';
import type { Thread } from '../ipc/bindings/Thread';
import { homeOf } from './home-of';

/** `avatarUrl` is empty until a sync has stored the owner's logo for one of the owner's threads. */
export type RepoNode = { fullName: string; name: string; unread: number };
export type OwnerNode = { login: string; avatarUrl: string; unread: number; repos: RepoNode[] };
export type NavTree = {
  /** Unread list items: Need attention's unread items plus the unread threads of Your PRs, Your issues, and every repository. The dock badge counts the same. */
  inboxUnread: number;
  attention: { unread: number; categories: Record<AttentionCategory, number> };
  bookmarkedUnread: number;
  /** Unread threads in Your PRs and Your issues. */
  authored: { prs: number; issues: number };
  groups: { viewer: OwnerNode[]; organizations: OwnerNode[]; people: OwnerNode[] };
};

export const ATTENTION_ORDER: AttentionCategory[] = ['mention', 'team-mention', 'review-requested', 'team-review-requested', 'assign', 'approval-requested', 'security-alert'];

export const ATTENTION_LABELS: Record<AttentionCategory, string> = {
  mention: 'Mentioned you',
  'team-mention': 'Mentioned your team',
  'review-requested': 'Requested your review',
  'team-review-requested': "Requested your team's review",
  assign: 'Assigned',
  'approval-requested': 'Approval requests',
  'security-alert': 'Security alerts',
};

function byLogin(a: OwnerNode, b: OwnerNode): number {
  return a.login.localeCompare(b.login, undefined, { sensitivity: 'base' });
}

function byName(a: RepoNode, b: RepoNode): number {
  return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
}

/**
 * Category counts are unread attention items. Your PRs and Your issues count unread threads, as do owner and repo nodes,
 * which hold only the threads whose home is their repo. `thread.unread` is Rust's combination of local and remote state.
 */
export function buildNavTree(threads: Thread[], accountLogin: string | undefined): NavTree {
  const categories: Record<AttentionCategory, number> = { mention: 0, 'team-mention': 0, 'review-requested': 0, 'team-review-requested': 0, assign: 0, 'approval-requested': 0, 'security-alert': 0 };
  let attentionUnread = 0;
  let bookmarkedUnread = 0;
  const authored = { prs: 0, issues: 0 };
  const owners = new Map<string, { node: OwnerNode; ownerType: Thread['ownerType'] }>();

  for (const thread of threads) {
    if (thread.bookmarked && thread.unread) {
      bookmarkedUnread += 1;
    }
    if (thread.isDone) {
      continue;
    }
    for (const item of thread.attention) {
      if (item.unread) {
        categories[item.category] += 1;
        attentionUnread += 1;
      }
    }
    const home = homeOf(thread);
    if (home === 'your-prs' || home === 'your-issues') {
      if (thread.unread) {
        authored[home === 'your-prs' ? 'prs' : 'issues'] += 1;
      }
      continue;
    }
    if (home === 'attention') {
      continue;
    }
    let owner = owners.get(thread.orgLogin);
    if (!owner) {
      owner = { node: { login: thread.orgLogin, avatarUrl: '', unread: 0, repos: [] }, ownerType: thread.ownerType };
      owners.set(thread.orgLogin, owner);
    }
    owner.node.avatarUrl ||= thread.orgAvatarUrl;
    let repo = owner.node.repos.find((candidate) => candidate.fullName === thread.repoFullName);
    if (!repo) {
      repo = { fullName: thread.repoFullName, name: thread.repoName, unread: 0 };
      owner.node.repos.push(repo);
    }
    if (thread.unread) {
      repo.unread += 1;
      owner.node.unread += 1;
    }
  }

  const groups: NavTree['groups'] = { viewer: [], organizations: [], people: [] };
  for (const { node, ownerType } of owners.values()) {
    node.repos.sort(byName);
    if (accountLogin !== undefined && node.login.toLowerCase() === accountLogin.toLowerCase()) {
      groups.viewer.push(node);
    } else if (ownerType === 'user') {
      groups.people.push(node);
    } else {
      groups.organizations.push(node);
    }
  }
  groups.viewer.sort(byLogin);
  groups.organizations.sort(byLogin);
  groups.people.sort(byLogin);

  let repoUnread = 0;
  for (const { node } of owners.values()) {
    repoUnread += node.unread;
  }
  const inboxUnread = attentionUnread + authored.prs + authored.issues + repoUnread;

  return { inboxUnread, attention: { unread: attentionUnread, categories }, bookmarkedUnread, authored, groups };
}
