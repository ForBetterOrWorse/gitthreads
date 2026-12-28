import type { AttentionCategory } from '../ipc/bindings/AttentionCategory';
import type { Thread } from '../ipc/bindings/Thread';
import { countsTowardUnread, homeOf, isThreadUnread } from './home-of';
import { reminderState } from './reminder-state';

/** `avatarUrl` is empty until a sync has stored the owner's logo for one of the owner's threads. */
export type RepoNode = { fullName: string; name: string; unread: number };
/** `square` is true for an organization, whose logo is square. A person's is round. */
export type OwnerNode = { login: string; avatarUrl: string; square: boolean; unread: number; repos: RepoNode[] };
export type NavTree = {
  /** Unread threads in Inbox, which shows each thread once. The dock badge counts the same. */
  inboxUnread: number;
  attention: { unread: number; categories: Record<AttentionCategory, number> };
  bookmarkedUnread: number;
  /** Whether any thread, Done or not, has a reminder. */
  hasReminders: boolean;
  /** Threads, Done or not, whose reminder is due. */
  remindersDue: number;
  /** Unread threads in Your PRs and Your issues. */
  authored: { prs: number; issues: number };
  /** The signed-in account first, then every other owner A to Z. */
  owners: OwnerNode[];
};

export const ATTENTION_ORDER: AttentionCategory[] = ['mention', 'team-mention', 'review-requested', 'team-review-requested', 'assign', 'approval-requested', 'security-alert'];

export const ATTENTION_LABELS: Record<AttentionCategory, string> = {
  mention: 'Mentioned you',
  'team-mention': 'Mentioned your team',
  'review-requested': 'Requested your review',
  'team-review-requested': "Requested your team's review",
  assign: 'Assigned you',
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
 * which hold only the threads whose home is their repo. Inbox counts every unread non-Done thread once (`isThreadUnread`).
 * Reminders counts due reminders, read or not.
 */
export function buildNavTree(threads: Thread[], accountLogin: string | undefined): NavTree {
  const categories: Record<AttentionCategory, number> = { mention: 0, 'team-mention': 0, 'review-requested': 0, 'team-review-requested': 0, assign: 0, 'approval-requested': 0, 'security-alert': 0 };
  let attentionUnread = 0;
  let inboxUnread = 0;
  let bookmarkedUnread = 0;
  let hasReminders = false;
  let remindersDue = 0;
  const authored = { prs: 0, issues: 0 };
  const ownersByLogin = new Map<string, OwnerNode>();

  for (const thread of threads) {
    const unread = isThreadUnread(thread);
    if (thread.bookmarked && unread) {
      bookmarkedUnread += 1;
    }
    if (thread.reminder) {
      hasReminders = true;
      if (reminderState(thread.reminder) === 'due') {
        remindersDue += 1;
      }
    }
    if (thread.isDone) {
      continue;
    }
    for (const item of thread.attention) {
      if (item.unread) {
        categories[item.category] += 1;
      }
      if (countsTowardUnread(item)) {
        attentionUnread += 1;
      }
    }
    if (unread) {
      inboxUnread += 1;
    }
    const home = homeOf(thread);
    if (home === 'your-prs' || home === 'your-issues') {
      if (unread) {
        authored[home === 'your-prs' ? 'prs' : 'issues'] += 1;
      }
      continue;
    }
    if (home === 'attention') {
      continue;
    }
    let owner = ownersByLogin.get(thread.orgLogin);
    if (!owner) {
      owner = { login: thread.orgLogin, avatarUrl: '', square: thread.ownerType === 'organization', unread: 0, repos: [] };
      ownersByLogin.set(thread.orgLogin, owner);
    }
    owner.avatarUrl ||= thread.orgAvatarUrl;
    let repo = owner.repos.find((candidate) => candidate.fullName === thread.repoFullName);
    if (!repo) {
      repo = { fullName: thread.repoFullName, name: thread.repoName, unread: 0 };
      owner.repos.push(repo);
    }
    if (unread) {
      repo.unread += 1;
      owner.unread += 1;
    }
  }

  const isViewer = (owner: OwnerNode) => accountLogin !== undefined && owner.login.toLowerCase() === accountLogin.toLowerCase();
  const owners = [...ownersByLogin.values()].sort((a, b) => Number(isViewer(b)) - Number(isViewer(a)) || byLogin(a, b));
  for (const owner of owners) {
    owner.repos.sort(byName);
  }

  return { inboxUnread, attention: { unread: attentionUnread, categories }, bookmarkedUnread, hasReminders, remindersDue, authored, owners };
}
