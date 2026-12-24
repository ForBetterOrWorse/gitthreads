import { describeNewUpdatesRefusal } from '../components/feedback/github-errors';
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
function refusedKind(kind: TriageKind): 'done' | 'read' | null {
  return kind === 'done' || kind === 'read' ? kind : null;
}

/** The keys whose thread offers the action. Only Subscribe and Unsubscribe are ever left out: a pull request's row has a subscription to change only while the pull request's own notification is in the inbox. */
export function keysOffering(kind: TriageKind, keys: string[]): string[] {
  if (kind !== 'subscribe' && kind !== 'unsubscribe') {
    return keys;
  }
  const offering = new Set(
    useInboxStore
      .getState()
      .threads.filter((thread) => thread.canUnsubscribe)
      .map((thread) => thread.rowKey)
  );
  return keys.filter((key) => offering.has(parseItemKey(key).rowKey));
}

/** True when a target is a thread or a whole-thread item of a thread with new updates. */
function targetsThreadWithNewUpdates(targetKeys: string[]): boolean {
  const { hasNewUpdates } = useInboxStore.getState();
  return targetKeys.some((key) => {
    const target = parseItemKey(key);
    return (target.category === null || isWholeThread(target.category)) && hasNewUpdates(target.rowKey);
  });
}

/**
 * A refusal about the open thread alone shows in the pane's new-updates banner, which already names the cause, so the window shows one
 * message about it. A refusal about any other thread shows in an app banner, since its row shows nothing about held updates and the press
 * may come from a row button that disappears or a key.
 */
function refuse(kind: 'done' | 'read', targetKeys: string[]) {
  const rowKeys = new Set(targetKeys.map((key) => parseItemKey(key).rowKey));
  const message = describeNewUpdatesRefusal(kind, rowKeys.size);
  const view = useViewStore.getState();
  const openRowKey = view.openId === null ? null : parseItemKey(view.openId).rowKey;
  if (openRowKey !== null && rowKeys.size === 1 && rowKeys.has(openRowKey)) {
    view.setNewUpdatesRefusal({ rowKey: openRowKey, holdId: useInboxStore.getState().holdId, message });
  } else {
    view.setFailure({ message, blocked: true, action: { label: 'Load updates', onAction: loadHeldItems } });
  }
}

/**
 * Applies a triage action to list items and tidies the view state around it: an open item that leaves the list
 * closes when its item or thread is marked done, and items that left the list drop out of the selection. Done on a whole-thread item or a thread
 * marks the thread Done, which removes all its items. Done, Read, Subscribe, and Unsubscribe do nothing while offline or rate limited, because
 * activity the app cannot see could be hidden by a change sent later. Bookmark and Mark as unread never reach GitHub and always run. When the action would hide new updates, it does nothing
 * for any target, so a bulk action is never half applied, and offers to load them instead. Subscribe and Unsubscribe leave out the
 * targets that offer neither.
 */
export function runTriageAction(kind: TriageKind, requestedKeys: string[], options?: TriageOptions): void {
  const targetKeys = keysOffering(kind, requestedKeys);
  if (unavailableReasonNow(kind) !== null || targetKeys.length === 0) {
    return;
  }
  const refused = refusedKind(kind);
  if (refused !== null && targetsThreadWithNewUpdates(targetKeys)) {
    refuse(refused, targetKeys);
    return;
  }
  // The optimistic change is written before this call returns.
  void useInboxStore.getState().applyAction(kind, targetKeys, options);
  const stillInView = new Set(currentItems().map((item) => item.key));
  const targetRows = new Set(targetKeys.map((key) => parseItemKey(key).rowKey));
  const isGone = (key: string) => !stillInView.has(key) && targetRows.has(parseItemKey(key).rowKey);
  const view = useViewStore.getState();
  if (kind === 'done' && view.openId !== null) {
    const { rowKey } = parseItemKey(view.openId);
    const threadDone = targetKeys.some((key) => {
      const target = parseItemKey(key);
      return target.rowKey === rowKey && (target.category === null || isWholeThread(target.category));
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
