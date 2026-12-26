import { BellIcon, BellSlashIcon, BookmarkFillIcon, BookmarkIcon, CheckIcon, ClockIcon, DotFillIcon, ReadIcon, StopwatchIcon, type Icon } from '@primer/octicons-react';
import { isThreadUnread } from '../../inbox/home-of';
import { upcomingReminder } from '../../inbox/reminder-state';
import type { Thread } from '../../ipc/bindings/Thread';
import type { ThreadAttention } from '../../ipc/bindings/ThreadAttention';
import type { TriageKind } from '../../store/inbox-store';

export type ThreadAction = { type: 'triage'; kind: TriageKind; label: string; icon: Icon } | { type: 'reminder'; label: string; icon: Icon } | { type: 'openOnGithub' } | { type: 'copyLink' };

/** Every action a thread offers, in the order a list row and the conversation header show them. A Done thread can't be marked or unsubscribed, and a thread with no subscription to change offers neither Subscribe nor Unsubscribe. An attention item toggles its own read state. */
export function threadActions(thread: Thread, attention: ThreadAttention | null = null): ThreadAction[] {
  const triage = (kind: TriageKind, label: string, icon: Icon): ThreadAction => ({ type: 'triage', kind, label, icon });
  const unread = attention ? attention.unread : isThreadUnread(thread);
  const marking = thread.isDone ? [] : [triage('done', 'Mark as done', CheckIcon), unread ? triage('read', 'Mark as read', ReadIcon) : triage('unread', 'Mark as unread', DotFillIcon)];
  const bookmark = thread.bookmarked ? triage('unbookmark', 'Remove bookmark', BookmarkFillIcon) : triage('bookmark', 'Bookmark', BookmarkIcon);
  const subscription = thread.isDone || !thread.canUnsubscribe ? [] : [thread.unsubscribed ? triage('subscribe', 'Subscribe', BellIcon) : triage('unsubscribe', 'Unsubscribe', BellSlashIcon)];
  const reminder: ThreadAction = upcomingReminder(thread) ? { type: 'reminder', label: 'Change reminder', icon: StopwatchIcon } : { type: 'reminder', label: 'Set reminder', icon: ClockIcon };
  return [...marking, { type: 'openOnGithub' }, reminder, bookmark, ...subscription, { type: 'copyLink' }];
}

/** Splits actions into buttons and More actions menu items, so that at most `limit` buttons show, counting the menu's own. */
export function splitActions(actions: ThreadAction[], limit: number): { buttons: ThreadAction[]; menu: ThreadAction[] } {
  if (actions.length <= limit) {
    return { buttons: actions, menu: [] };
  }
  return { buttons: actions.slice(0, limit - 1), menu: actions.slice(limit - 1) };
}
