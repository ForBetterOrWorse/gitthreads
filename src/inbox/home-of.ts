import type { AttentionCategory } from '../ipc/bindings/AttentionCategory';
import type { Thread } from '../ipc/bindings/Thread';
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

/** The one list that holds a thread. `thread.attention` holds uncleared items only. */
export function homeOf(thread: Thread): Home {
  if (thread.attention.some((item) => isWholeThread(item.category))) {
    return 'attention';
  }
  if (thread.isAuthor && thread.subjectType === 'PullRequest') {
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
