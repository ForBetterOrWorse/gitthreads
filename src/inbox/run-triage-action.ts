import { applyPending, useInboxStore, type TriageKind, type TriageOptions } from '../store/inbox-store';
import { useViewStore } from '../store/view-store';
import { unavailableReasonNow } from './github-availability';
import { isWholeThread } from './home-of';
import { loadHeldItems } from './load-held-items';
import { parseItemKey, selectItems, type ListItem } from './select-items';

/** The items the list shows right now, with optimistic edits applied. */
export function currentItems(): ListItem[] {
  const { threads, pending } = useInboxStore.getState();
  const view = useViewStore.getState();
  return selectItems(applyPending(threads, pending), { nav: view.nav, filters: view.filters, query: view.query, scope: view.scope });
}

/**
 * GitHub marks a whole thread done or read, including activity a held sync brought in, so Done and Read on a thread or a whole-thread
 * item wait while the thread has new updates (unread held changes). Item-scoped Done and Read touch only the shown events and stay allowed,
 * and so does a thread whose held change the user already read.
 */
const BLOCKED_VERBS: Partial<Record<TriageKind, string>> = {
  done: 'mark as done',
  read: 'mark as read',
};

/** True when a target is a thread or a whole-thread item of a thread with new updates. */
function targetsThreadWithNewUpdates(targetKeys: string[]): boolean {
  const { hasNewUpdates } = useInboxStore.getState();
  return targetKeys.some((key) => {
    const target = parseItemKey(key);
    return (target.category === null || isWholeThread(target.category)) && hasNewUpdates(target.threadId);
  });
}

function blockedMessage(verb: string, targetKeys: string[]): string {
  const threadCount = new Set(targetKeys.map((key) => parseItemKey(key).threadId)).size;
  return threadCount === 1 ? `Can't ${verb} because this thread has new updates.` : `Can't ${verb} because some of these threads have new updates.`;
}

/**
 * Applies a triage action to list items and tidies the view state around it: an open item that leaves the list
 * closes when its item or thread is marked done, and items that left the list drop out of the selection. Done on a whole-thread item or a thread
 * marks the thread Done, which removes all its items. Done, Read, Subscribe, and Unsubscribe do nothing while offline or rate limited, because
 * activity the app cannot see could be hidden by a change sent later. Bookmark and Mark as unread never reach GitHub and always run. When the action would hide new updates, it does nothing
 * for any target, so a bulk action is never half applied, and offers to load them instead.
 */
export function runTriageAction(kind: TriageKind, targetKeys: string[], options?: TriageOptions): void {
  if (unavailableReasonNow(kind) !== null || targetKeys.length === 0) {
    return;
  }
  const blockedVerb = BLOCKED_VERBS[kind];
  if (blockedVerb !== undefined && targetsThreadWithNewUpdates(targetKeys)) {
    useViewStore.getState().setFailure({ message: blockedMessage(blockedVerb, targetKeys), blocked: true, action: { label: 'Load updates', onAction: loadHeldItems } });
    return;
  }
  // The optimistic change is written before this call returns.
  void useInboxStore.getState().applyAction(kind, targetKeys, options);
  const stillInView = new Set(currentItems().map((item) => item.key));
  const targetThreads = new Set(targetKeys.map((key) => parseItemKey(key).threadId));
  const isGone = (key: string) => !stillInView.has(key) && targetThreads.has(parseItemKey(key).threadId);
  const view = useViewStore.getState();
  if (kind === 'done' && view.openId !== null) {
    const { threadId } = parseItemKey(view.openId);
    const threadDone = targetKeys.some((key) => {
      const target = parseItemKey(key);
      return target.threadId === threadId && (target.category === null || isWholeThread(target.category));
    });
    if (!stillInView.has(view.openId) && (threadDone || targetKeys.includes(view.openId))) {
      view.setOpenId(null);
    }
  }
  const goneSelected = [...view.selection].filter(isGone);
  if (goneSelected.length > 0) {
    view.setSelection(new Set([...view.selection].filter((key) => !goneSelected.includes(key))));
  }
}
