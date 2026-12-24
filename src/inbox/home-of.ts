import type { AttentionCategory } from '../ipc/bindings/AttentionCategory';
import type { Thread } from '../ipc/bindings/Thread';
import type { ThreadAttention } from '../ipc/bindings/ThreadAttention';
import type { NavKey } from '../store/view-store';

export type Home = 'attention' | 'your-prs' | 'your-issues' | 'repo';

export type WholeThreadCategory = 'approval-requested' | 'security-alert';
export type EventCategory = Exclude<AttentionCategory, WholeThreadCategory>;

/** Mirrors `AttentionCategory::is_whole_thread` in Rust: the thread itself needs attention, not one event in it. */
export function isWholeThread(category: AttentionCategory): category is WholeThreadCategory {
  return category === 'approval-requested' || category === 'security-alert';
}

/** An event only the notification shows has no entry in the conversation: its id is `notification:<updated_at>`. */
export function isNotificationEvent(event: { id: string }): boolean {
  return event.id.startsWith('notification:');
}

/**
 * A thread is unread while any part of it is: the thread itself or one of its attention items. Every list shares this one read
 * state, as an email is read or unread in every folder it is filed in. Mirrors the rule of `threads::unread_item_count` in Rust.
 */
export function isThreadUnread(thread: Thread): boolean {
  return thread.unread || thread.attention.some(countsTowardUnread);
}

/**
 * Whether an unread attention item makes its thread unread and counts toward Need attention and the app icon badge. Requested your
 * team's review never does: it shows unread only in its own list. Mirrors the same rule in Rust.
 */
export function countsTowardUnread(item: ThreadAttention): boolean {
  return item.unread && item.category !== 'team-review-requested';
}

/** The one list that holds a thread. `thread.attention` holds uncleared items only. */
export function homeOf(thread: Thread): Home {
  if (thread.attention.some((item) => isWholeThread(item.category))) {
    return 'attention';
  }
  if ((thread.isAuthor && thread.subjectType === 'PullRequest') || thread.isFromViewerPr) {
    return 'your-prs';
  }
  if (thread.isAuthor && thread.subjectType === 'Issue') {
    return 'your-issues';
  }
  return 'repo';
}

/** The nav entry that lists the thread in its home. */
export function homeNav(thread: Thread): NavKey {
  const home = homeOf(thread);
  switch (home) {
    case 'attention':
      return { kind: 'attention' };
    case 'your-prs':
      return { kind: 'authored', subject: 'pr' };
    case 'your-issues':
      return { kind: 'authored', subject: 'issue' };
    case 'repo':
      return { kind: 'repo', repo: thread.repoFullName };
  }
}
