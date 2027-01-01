import type { UnlistenFn } from '@tauri-apps/api/event';
import { create } from 'zustand';
import { announce } from '../components/live-region/announce';
import type { Inbox } from '../ipc/bindings/Inbox';
import type { ActionOutcome } from '../ipc/bindings/ActionOutcome';
import type { Thread } from '../ipc/bindings/Thread';
import type { TriageKind } from '../ipc/bindings/TriageKind';
import type { AttentionCategory } from '../ipc/bindings/AttentionCategory';
import { clearAttention, getInbox, markDone, markRead, markReminderSeen, markUnread, removeReminder, setAttentionRead, setBookmarked, setReminder, subscribe, unsubscribe, listDoneThreads } from '../ipc/commands';
import { isWholeThread } from '../inbox/home-of';
import { hasReminder } from '../inbox/reminder-state';
import { isItemUnread, itemKey, parseItemKey, resolveItem, selectItems, showsDone, type ListItem } from '../inbox/select-items';
import { buildNavTree } from '../inbox/build-nav-tree';
import { isNavShown, shownCategories } from '../inbox/sidebar-rows';
import { describeLocalFailure, describeReminderFailure, type Noun } from '../components/feedback/github-errors';
import { usePreferencesStore } from './preferences-store';
import { useRestoreStore } from './restore-store';
import { useSessionStore } from './session-store';
import { NO_FILTERS, useViewStore, type NavKey } from './view-store';
import { useWindowFocusStore } from './window-focus-store';
import { onInboxChanged } from '../ipc/events';
import { heldItemsMessage } from './held-items-message';

export type ThreadPatch = Partial<Thread>;

/** Layers optimistic edits, by row key, over the snapshot. Components memoize it on `threads` and `pending`. */
export function applyPending(threads: Thread[], pending: Map<string, ThreadPatch | 'removed'>): Thread[] {
  if (pending.size === 0) {
    return threads;
  }
  const visible: Thread[] = [];
  for (const thread of threads) {
    const change = pending.get(thread.rowKey);
    if (change === 'removed') {
      continue;
    }
    visible.push(change ? { ...thread, ...change } : thread);
  }
  return visible;
}

/**
 * Layers optimistic edits over rows read apart from the snapshot, such as the Done list's. Such a row never leaves: a pending removal
 * took its last bookmark or reminder, so it shows with neither.
 */
function applyPendingOffSnapshot(threads: Thread[], pending: Map<string, ThreadPatch | 'removed'>): Thread[] {
  if (pending.size === 0) {
    return threads;
  }
  return threads.map((thread) => {
    const change = pending.get(thread.rowKey);
    if (change === undefined) {
      return thread;
    }
    return { ...thread, ...(change === 'removed' ? { bookmarked: false, reminder: null } : change) };
  });
}

/** The rows the list on screen picks from: the Done list's own rows, and the snapshot for every other list and for a search of all repositories. */
export function listRows(threads: Thread[], pending: Map<string, ThreadPatch | 'removed'>, doneThreads: Thread[] | null, { nav, scope, query }: { nav: NavKey; scope: 'view' | 'all'; query: string }): Thread[] {
  return showsDone(nav, scope, query) ? applyPendingOffSnapshot(doneThreads ?? [], pending) : applyPending(threads, pending);
}

/**
 * The rows a list item key can name, with pending edits: the snapshot's, then the Done list's, then the opened thread that no list may
 * show. Only lookups by key use it.
 */
export function lookupThreads(threads: Thread[], pending: Map<string, ThreadPatch | 'removed'>, doneThreads: Thread[] | null, openedThread: Thread | null): Thread[] {
  const shown = applyPending(threads, pending);
  if (doneThreads === null && openedThread === null) {
    return shown;
  }
  const rowKeys = new Set(shown.map((thread) => thread.rowKey));
  const others: Thread[] = [];
  for (const thread of [...(doneThreads ?? []), ...(openedThread === null ? [] : [openedThread])]) {
    if (!rowKeys.has(thread.rowKey)) {
      rowKeys.add(thread.rowKey);
      others.push(thread);
    }
  }
  return others.length === 0 ? shown : [...shown, ...applyPendingOffSnapshot(others, pending)];
}

export type { TriageKind };

const COMMANDS: Record<TriageKind, (ids: string[]) => Promise<ActionOutcome>> = {
  done: markDone,
  read: markRead,
  unread: markUnread,
  unsubscribe,
  subscribe,
  bookmark: (ids) => setBookmarked(ids, true),
  unbookmark: (ids) => setBookmarked(ids, false),
};

/** Spoken once the action succeeds, with the thread's title for one target or "<n> items" or "<n> threads" for several. */
const SUCCESS_MESSAGES: Record<TriageKind, (subject: string) => string> = {
  done: (subject) => `Marked as done: ${subject}`,
  read: (subject) => `Marked as read: ${subject}`,
  unread: (subject) => `Marked as unread: ${subject}`,
  unsubscribe: (subject) => `Unsubscribed from ${subject}`,
  subscribe: (subject) => `Subscribed to ${subject}`,
  bookmark: (subject) => `Bookmarked: ${subject}`,
  unbookmark: (subject) => `Removed bookmark: ${subject}`,
};

export type TriageOptions = {
  /** False for an action the app takes on its own, such as marking a thread read when it opens. Defaults to true. */
  announce?: boolean;
};

/** What a list item key names: a whole thread, or one of its attention items. */
type Target = { key: string; rowKey: string; category: AttentionCategory | null };

type ItemTarget = Target & { category: AttentionCategory };

/**
 * Read, Unread, and Done on an attention item of an event category act on that item's events: Read and Unread set their read state,
 * and Done clears them locally, because GitHub has no per-event state. A whole-thread item is the thread, so every action on it,
 * and every other action, acts on the thread.
 */
function isItemScoped(kind: TriageKind, target: Target): target is ItemTarget {
  if (target.category === null || isWholeThread(target.category)) {
    return false;
  }
  return kind === 'read' || kind === 'unread' || kind === 'done';
}

function setItemsUnread(thread: Thread, matches: (category: AttentionCategory) => boolean, unread: boolean): Thread['attention'] {
  return thread.attention.map((item) => (matches(item.category) ? { ...item, unread } : item));
}

/** The visible change an action makes to one thread before Rust confirms it. `null` when the row looks the same. */
function optimisticChange(kind: TriageKind, thread: Thread, category: AttentionCategory | null): ThreadPatch | 'removed' | null {
  switch (kind) {
    case 'done':
      if (category !== null && !isWholeThread(category)) {
        return { attention: thread.attention.filter((item) => item.category !== category) };
      }
      // A thread with a bookmark or a reminder stays in the snapshot as a Done thread.
      return thread.bookmarked || thread.reminder ? { isDone: true, attention: [] } : 'removed';
    case 'read':
      if (category === null || isWholeThread(category)) {
        return { unread: false, updates: [], attention: setItemsUnread(thread, () => true, false) };
      }
      return { attention: setItemsUnread(thread, (itemCategory) => itemCategory === category, false) };
    case 'unread':
      if (category === null || isWholeThread(category)) {
        return { unread: true, attention: setItemsUnread(thread, isWholeThread, true) };
      }
      return { attention: setItemsUnread(thread, (itemCategory) => itemCategory === category, true) };
    case 'bookmark':
      return { bookmarked: true };
    case 'unbookmark':
      // A Done thread with neither a bookmark nor a reminder leaves the snapshot.
      return thread.isDone && !thread.reminder ? 'removed' : { bookmarked: false };
    case 'unsubscribe':
      return { unsubscribed: true };
    case 'subscribe':
      return { unsubscribed: false };
  }
}

/** The visible change a reminder makes to its thread: `dueAt` sets one, and `null` removes it. */
function reminderChange(thread: Thread, dueAt: string | null): ThreadPatch | 'removed' {
  if (dueAt !== null) {
    return { reminder: { dueAt, isDue: false, leavesAt: null } };
  }
  return thread.isDone && !thread.bookmarked ? 'removed' : { reminder: null };
}

/** Folds the changes of every target on one thread into one patch. */
function patchFor(kind: TriageKind, thread: Thread, targets: Target[]): ThreadPatch | 'removed' | null {
  let current = thread;
  let merged: ThreadPatch | null = null;
  for (const target of targets) {
    const change = optimisticChange(kind, current, target.category);
    if (change === 'removed') {
      return 'removed';
    }
    if (change !== null) {
      current = { ...current, ...change };
      merged = { ...(merged ?? {}), ...change };
    }
  }
  return merged;
}

/** Every key an action receives comes from a row of the snapshot, the Done list, or the opened thread, so a missing row is a bug. */
function shownRow(threads: Thread[], rowKey: string): Thread {
  const row = threads.find((thread) => thread.rowKey === rowKey);
  if (row === undefined) {
    throw new Error(`No row ${rowKey} in the inbox snapshot`);
  }
  return row;
}

/** Adds the rows of threads the snapshot lacks, so that an action's outcome applies to them and can list them. A row a sync brought in meanwhile stays as it is. */
function withRows(threads: Thread[], rows: Thread[]): Thread[] {
  if (rows.length === 0) {
    return threads;
  }
  const present = new Set(threads.map((thread) => thread.rowKey));
  return [...threads, ...rows.filter((row) => !present.has(row.rowKey))];
}

/**
 * The rows with these keys that the snapshot lacks, from the Done list or the opened thread. Read before a command is sent, because
 * the user may open something else before it answers.
 */
function unlistedRows(rowKeys: ReadonlySet<string>): Thread[] {
  const { threads, doneThreads, openedThread } = useInboxStore.getState();
  const listed = new Set(threads.map((thread) => thread.rowKey));
  return lookupThreads(threads, new Map(), doneThreads, openedThread).filter((thread) => rowKeys.has(thread.rowKey) && !listed.has(thread.rowKey));
}

/** The ids of the events the list shows for one item, so the command touches only those. */
function shownEventIds(row: Thread, category: AttentionCategory): string[] {
  return row.attention.find((candidate) => candidate.category === category)?.events.map((event) => event.id) ?? [];
}

/**
 * The notifications a thread command gets: every one the shown row is made of, and never one that only a held sync knows, because
 * the user has not seen it. Only the notification that stands for the row has a subscription.
 */
function sentNotificationIds(kind: TriageKind, row: Thread): string[] {
  return kind === 'subscribe' || kind === 'unsubscribe' ? [row.id] : row.notificationIds;
}

/** What changed a thread: a triage action, or a change to its reminder. */
type ChangeSource = TriageKind | 'reminder';

/**
 * Copies the fields the action owns from a returned row onto the row the screen shows, and leaves everything else (title, `updatedAt`,
 * events, and the fields other actions own) as shown, so a returned row never reveals synced data the screen has not shown yet: the
 * returned row's read state may count held changes, so Bookmark or Unsubscribe must not copy it. An attention item is present
 * when the returned row has its category. The shown `id` and `notificationIds` stay too, so the next action still reaches only what
 * the screen shows.
 */
function takeOwnFields(shown: Thread, returned: Thread, source: ChangeSource): Thread {
  switch (source) {
    case 'reminder':
      return { ...shown, reminder: returned.reminder };
    case 'done':
    case 'read':
    case 'unread': {
      const attention = shown.attention.flatMap((item) => {
        const current = returned.attention.find((candidate) => candidate.category === item.category);
        return current ? [{ ...item, unread: current.unread }] : [];
      });
      return { ...shown, unread: returned.unread, updates: returned.updates, isDone: returned.isDone, attention };
    }
    case 'bookmark':
    case 'unbookmark':
      return { ...shown, bookmarked: returned.bookmarked };
    case 'subscribe':
    case 'unsubscribe':
      return { ...shown, unsubscribed: returned.unsubscribed };
  }
}

/**
 * The row after an action, or `null` when it leaves the list. A returned row can include a notification the row lacks: one that
 * came with a sync the screen has not shown. Its read and Done state then covers that notification too, so the row takes the change
 * the user asked for instead. A row that is back after Done, through a notification it already knew, is only what is left of it.
 */
function rowAfter(row: Thread, returned: Thread, source: ChangeSource): Thread | null {
  if (source === 'done' || source === 'read' || source === 'unread') {
    if (returned.notificationIds.some((id) => !row.notificationIds.includes(id))) {
      const change = optimisticChange(source, row, null);
      return change === 'removed' ? null : { ...row, ...change };
    }
    if (source === 'done' && !returned.isDone) {
      return returned;
    }
  }
  return takeOwnFields(row, returned, source);
}

function applyOutcome(threads: Thread[], outcome: ActionOutcome, source: ChangeSource): Thread[] {
  const removed = new Set(outcome.removedRowKeys);
  const returnedByKey = new Map(outcome.threads.map((returned) => [returned.rowKey, returned]));
  const next: Thread[] = [];
  for (const thread of threads) {
    const returned = returnedByKey.get(thread.rowKey);
    if (returned) {
      const row = rowAfter(thread, returned, source);
      if (row !== null) {
        next.push(row);
      }
    } else if (!removed.has(thread.rowKey) && !thread.notificationIds.every((id) => removed.has(id))) {
      // A notification a sync deleted is named by its id, not by its row's key.
      next.push(thread);
    }
  }
  return next;
}

/**
 * The attention items a row keeps from a held sync: one that is gone from the held row leaves, and one that was read turns read. A new
 * item or event stays held. The item the reader has open stays, so the pane does not empty.
 */
function keepHeldAttention(thread: Thread, held: Thread, openId: string | null): Thread['attention'] {
  let changed = false;
  const attention = thread.attention.flatMap((item) => {
    const heldItem = held.attention.find((candidate) => candidate.category === item.category);
    if (heldItem === undefined && itemKey(thread, item.category) !== openId) {
      changed = true;
      return [];
    }
    if (item.unread && heldItem?.unread === false) {
      changed = true;
      return [{ ...item, unread: false }];
    }
    return [item];
  });
  return changed ? attention : thread.attention;
}

/** By their fields, because every snapshot holds new objects. */
function isSameReminder(a: Thread['reminder'], b: Thread['reminder']): boolean {
  return a?.dueAt === b?.dueAt && a?.isDue === b?.isDue && a?.leavesAt === b?.leavesAt;
}

/**
 * The shown rows with the held changes that bring nothing new to read. No button offers to load those, so held back they would leave
 * the list wrong and its counts different from the dock badge, which is never held.
 *
 * - A row that left the inbox leaves the list, and one that was read turns read, whatever else is held for it. The open row stays
 *   until the reader opens something else.
 * - The check status is always taken, and the draft status while the subject stays open.
 * - The reminder is always taken, so one that comes due shows at once.
 * - A failed run that settled, and a merge or close, are taken only when nothing newer is held for the row, and otherwise wait for it.
 *
 * `updatedAt` stays as shown, because a new one fetches the conversation again.
 */
function takeSilentChanges(shown: Thread[], incoming: Thread[], openId: string | null): Thread[] {
  const incomingByKey = new Map(incoming.map((thread) => [thread.rowKey, thread]));
  const openRowKey = openId === null ? null : parseItemKey(openId).rowKey;
  let changed = false;
  const next = shown.flatMap((thread) => {
    const held = incomingByKey.get(thread.rowKey);
    const isOpen = thread.rowKey === openRowKey;
    if (held === undefined) {
      changed ||= !isOpen;
      return isOpen ? [thread] : [];
    }
    const patch: ThreadPatch = {};
    if (!isSameReminder(held.reminder, thread.reminder)) {
      patch.reminder = held.reminder;
    }
    if (held.checkStatus !== thread.checkStatus) {
      patch.checkStatus = held.checkStatus;
    }
    if (thread.subjectState === 'open' && held.subjectState === 'open' && held.isDraft !== thread.isDraft) {
      patch.isDraft = held.isDraft;
    }
    // A bookmarked thread that is Done stays in the snapshot for the Bookmarked view.
    if (held.isDone && !thread.isDone && !isOpen) {
      patch.isDone = true;
    }
    if (thread.unread && !held.unread) {
      Object.assign(patch, { unread: false, updates: held.updates, newSince: held.newSince } satisfies ThreadPatch);
    }
    const attention = keepHeldAttention(thread, held, openId);
    if (attention !== thread.attention) {
      patch.attention = attention;
    }
    if (!hasNewerActivity(held, thread)) {
      if (held.subjectState !== thread.subjectState) {
        Object.assign(patch, { subjectState: held.subjectState, closeReason: held.closeReason, isDraft: held.isDraft, branchDeletable: held.branchDeletable } satisfies ThreadPatch);
      }
      if (thread.failedWorkflows.some((name) => !held.failedWorkflows.includes(name))) {
        Object.assign(patch, { failedWorkflows: held.failedWorkflows, updates: held.updates, newSince: held.newSince } satisfies ThreadPatch);
      }
      if (thread.workflowsNeedApproval && !held.workflowsNeedApproval) {
        patch.workflowsNeedApproval = false;
      }
    }
    if (Object.keys(patch).length === 0) {
      return [thread];
    }
    changed = true;
    return [{ ...thread, ...patch }];
  });
  return changed ? next : shown;
}

/** Takes the keys that no longer name a row or item out of the selection, so one that returns to the list does not come back selected. */
function deselectRemoved() {
  const { selection, setSelection } = useViewStore.getState();
  // Until a restore has read every row, a selected one can be missing without being gone.
  if (selection.size === 0 || useRestoreStore.getState().loading) {
    return;
  }
  const state = useInboxStore.getState();
  const threads = lookupThreads(state.threads, new Map(), state.doneThreads, state.openedThread);
  const remaining = [...selection].filter((key) => resolveItem(threads, key) !== null);
  if (remaining.length < selection.size) {
    setSelection(new Set(remaining));
  }
}

/** The events an item-scoped command was given. */
type SentEvents = { rowKey: string; category: AttentionCategory; eventIds: string[] };

/**
 * Applies the outcome of an item-scoped command to the one item it targeted. The returned row lists every uncleared event of the
 * category, including events a held sync added, so it cannot stand for the item. Done removes the sent events and the item once none
 * remain. Read and Unread set the item's state when every event of the item was sent, and otherwise take the returned state, which
 * then also covers the events not sent. Thread fields stay as shown, since item commands do not change them.
 */
function applyItemOutcome(threads: Thread[], kind: TriageKind, sent: SentEvents, outcome: ActionOutcome): Thread[] {
  const returned = outcome.threads.find((thread) => thread.rowKey === sent.rowKey)?.attention.find((item) => item.category === sent.category);
  const sentIds = new Set(sent.eventIds);
  return threads.map((thread) => {
    if (thread.rowKey !== sent.rowKey) {
      return thread;
    }
    const attention = thread.attention.flatMap((item) => {
      if (item.category !== sent.category) {
        return [item];
      }
      const remaining = item.events.filter((event) => !sentIds.has(event.id));
      // A thread a sync removed while the command ran returns no row; its remaining events keep their shown state.
      const unread = remaining.length === 0 ? kind === 'unread' : (returned?.unread ?? item.unread);
      if (kind !== 'done') {
        return [{ ...item, unread }];
      }
      return remaining.length === 0 ? [] : [{ ...item, events: remaining, latestEventAt: remaining[remaining.length - 1].createdAt, unread }];
    });
    return { ...thread, attention };
  });
}

/** A resolved command's outcome, with the events it was given when it was item-scoped. */
type Resolved = { outcome: ActionOutcome; sent: SentEvents | null };

/** Calls Rust for every target. Returns the keys whose command rejected and every command that resolved. */
async function execute(kind: TriageKind, targets: Target[], threads: Thread[]): Promise<{ failed: Set<string>; resolved: Resolved[] }> {
  const failed = new Set<string>();
  const resolved: Resolved[] = [];
  const itemTargets = targets.filter((target): target is ItemTarget => isItemScoped(kind, target));
  const threadTargets = targets.filter((target) => !isItemScoped(kind, target));
  const itemCalls = itemTargets.map(async (target) => {
    const row = shownRow(threads, target.rowKey);
    try {
      const sent: SentEvents = { rowKey: target.rowKey, category: target.category, eventIds: shownEventIds(row, target.category) };
      const outcome = await (kind === 'done' ? clearAttention(row.id, sent.category, sent.eventIds) : setAttentionRead(row.id, sent.category, kind === 'read', sent.eventIds));
      resolved.push({ outcome, sent });
    } catch {
      failed.add(target.key);
    }
  });
  const threadCall = async () => {
    if (threadTargets.length === 0) {
      return;
    }
    const ids = [...new Set(threadTargets.map((target) => target.rowKey))].flatMap((rowKey) => sentNotificationIds(kind, shownRow(threads, rowKey)));
    try {
      resolved.push({ outcome: await COMMANDS[kind](ids), sent: null });
    } catch {
      for (const target of threadTargets) {
        failed.add(target.key);
      }
    }
  };
  await Promise.all([...itemCalls, threadCall()]);
  return { failed, resolved };
}

function inboxItems(threads: Thread[]): ListItem[] {
  return selectItems(threads, { nav: { kind: 'inbox' }, filters: NO_FILTERS, query: '', scope: 'view', categories: [] });
}

/** The ids of a thread's attention events. A new mention or request can arrive without moving the thread's `activityAt`. */
function attentionEventIds(thread: Thread): string[] {
  return thread.attention.flatMap((attention) => attention.events.map((event) => event.id));
}

/** A value that changes when the thread's activity does: its `activityAt`, its update kinds, its attention event ids, and a wait for workflow approval. A housekeeping-only change moves none of them. */
function itemVersion(item: ListItem): string {
  return `${item.thread.activityAt}:${attentionEventIds(item.thread).join(',')}:${item.thread.updates.join(',')}:${item.thread.workflowsNeedApproval}`;
}

/**
 * True when `thread` of the newest snapshot has activity that `shown`, the same thread on screen (if any), lacks. A failed run can be
 * older than the row's newest activity, because its lookup can finish late, so a workflow that newly failed counts whatever its time.
 * So does a new wait for workflow approval, which can begin before the row's newest activity.
 */
function hasNewerActivity(thread: Thread, shown: Thread | undefined): boolean {
  if (shown === undefined || thread.activityAt > shown.activityAt) {
    return true;
  }
  const shownEvents = new Set(attentionEventIds(shown));
  return attentionEventIds(thread).some((id) => !shownEvents.has(id)) || thread.failedWorkflows.some((name) => !shown.failedWorkflows.includes(name)) || (thread.workflowsNeedApproval && !shown.workflowsNeedApproval);
}

/**
 * The new notifications of a held snapshot, as `<key>@<version>` by key, in Inbox order: Inbox list items of `incoming` that are
 * unread and absent from `shown` or have newer activity. A held change the user already read, such as a thread moved by the user's own
 * comment, is shown with the rest when loaded but is not new.
 */
function newItems(shown: Thread[], incoming: Thread[]): Map<string, string> {
  const shownItems = new Map(inboxItems(shown).map((item) => [item.key, item]));
  const found = new Map<string, string>();
  for (const item of inboxItems(incoming)) {
    if (isItemUnread(item) && hasNewerActivity(item.thread, shownItems.get(item.key)?.thread)) {
      found.set(item.key, `${item.key}@${itemVersion(item)}`);
    }
  }
  return found;
}

type HeldNewItems = { /** `<key>@<version>` by key, in Inbox order. */ versions: Map<string, string>; rowKeys: Set<string> };

const NO_HELD_NEW_ITEMS: HeldNewItems = { versions: new Map(), rowKeys: new Set() };

let heldCache: { threads: Thread[]; incoming: Thread[] | null; held: HeldNewItems } | null = null;

/**
 * The new items of the held snapshot and the row keys of their threads. Computed once per `threads` and `incoming` pair: the pair is
 * compared by identity, so any change to either, however it is written, recomputes it, and reads in between share the result.
 */
function heldNewItems(threads: Thread[], incoming: Thread[] | null): HeldNewItems {
  if (incoming === null) {
    return NO_HELD_NEW_ITEMS;
  }
  if (heldCache === null || heldCache.threads !== threads || heldCache.incoming !== incoming) {
    const versions = newItems(threads, incoming);
    heldCache = { threads, incoming, held: { versions, rowKeys: new Set([...versions.keys()].map((key) => parseItemKey(key).rowKey)) } };
  }
  return heldCache.held;
}

type InboxState = {
  /** The rows the screen shows: a snapshot, plus the changes of `incoming` that bring nothing new to read. Sync status lives in `sync-store`. */
  threads: Thread[];
  /** Whether the first `load` has settled, with or without threads. Until then the list has nothing real to show. */
  loaded: boolean;
  /** `shown` once a snapshot's rows are in `threads`, and `missed` when the first read failed. `null` until either. */
  snapshot: 'shown' | 'missed' | null;
  /** The newest snapshot while the window is focused and a sync's new activity is held back, else `null`. */
  incoming: Thread[] | null;
  /** Counts holds: goes up when `incoming` fills after being empty, and stays while later syncs replace it, so it names one stretch of held changes. */
  holdId: number;
  /** The new notifications already announced, so the same items never announce twice. Emptied whenever `incoming` clears. */
  announcedNew: Set<string>;
  /** The keys of the new notifications in `incoming` (unread Inbox list items that are absent from `threads` or have newer activity), in Inbox order. */
  newItemKeys: () => string[];
  newItemCount: () => number;
  /** True when the thread has at least one new notification held: an update the user has not read. */
  hasNewUpdates: (rowKey: string) => boolean;
  /** Shows the held snapshot, new notifications and read updates alike. Leaves navigation and focus to the caller. */
  showHeld: () => void;
  /**
   * The open thread when the snapshot had no row for it as it opened, such as a Done thread from a search or the Done list. Lists
   * and counts never see it (`lookupThreads`). Set before `openId`, and cleared when `openId` moves to another thread.
   */
  openedThread: Thread | null;
  /**
   * Every Done thread, newest first, while the Done list is open, else `null`, as it also is while the first read runs. Held apart
   * from the snapshot, which has a Done thread only when it has a bookmark or a reminder.
   */
  doneThreads: Thread[] | null;
  /** The newest read of the Done list failed. */
  doneFailed: boolean;
  /** Optimistic edits by row key, layered over `threads` until the matching `inbox-changed` arrives. */
  pending: Map<string, ThreadPatch | 'removed'>;
  visibleThreads: () => Thread[];
  /** `lookupThreads` of the current state. */
  lookupThreads: () => Thread[];
  setPending: (rowKey: string, change: ThreadPatch | 'removed') => void;
  clearPending: (rowKey: string) => void;
  /**
   * Takes list item keys (see `ListItem`). Shows the change at once, calls Rust, and rolls back the items that failed
   * (or every item when a call rejects), with a failure message in the view store. For the items that succeeded, applies the fields
   * the action owns from the returned rows, then announces.
   */
  applyAction: (kind: TriageKind, keys: string[], options?: TriageOptions) => Promise<void>;
  /** Sets or replaces the thread's reminder, showing it at once and rolling it back with a failure message if it can't be saved. `dueAt` is RFC 3339. */
  setReminder: (rowKey: string, dueAt: string) => Promise<void>;
  /** Removes the thread's reminder, in the same way. */
  removeReminder: (rowKey: string) => Promise<void>;
  /**
   * Records that the user opened the thread after its reminder came due. Nothing changes on screen until Rust answers, because
   * only Rust knows when the reminder then leaves.
   */
  markReminderSeen: (rowKey: string) => Promise<void>;
  /** Loads the launch snapshot and returns it whole, so the caller can hand the rest (sync status, rate limit) to its store. */
  load: () => Promise<Inbox>;
  subscribe: () => Promise<UnlistenFn>;
};

let latestSnapshotRequest = 0;

/** Overlapping reloads (two syncs, or a sync and an import) can resolve out of order. `threads` is null for a snapshot that a newer request has already replaced. */
async function fetchLatestInbox(): Promise<{ inbox: Inbox; threads: Thread[] | null }> {
  const request = ++latestSnapshotRequest;
  const inbox = await getInbox();
  return { inbox, threads: request === latestSnapshotRequest ? inbox.threads : null };
}

async function fetchLatestThreads(): Promise<Thread[] | null> {
  return (await fetchLatestInbox()).threads;
}

let latestDoneRequest = 0;
let appliedDoneRequest = 0;

/**
 * Reads the Done list again while it is open. An answer applies when it is newer than the one on screen, rather than only when it is
 * the latest request, so an action that awaits its own read has fresh rows even if a sync asked again meanwhile. A failed read keeps
 * the rows shown.
 */
async function reloadDone(): Promise<void> {
  if (useViewStore.getState().nav.kind !== 'done') {
    return;
  }
  const request = ++latestDoneRequest;
  let doneThreads: Thread[];
  try {
    doneThreads = await listDoneThreads();
  } catch {
    if (request === latestDoneRequest) {
      useInboxStore.setState({ doneFailed: true });
    }
    return;
  }
  if (request > appliedDoneRequest) {
    appliedDoneRequest = request;
    useInboxStore.setState({ doneThreads, doneFailed: false });
    deselectRemoved();
  }
}

/** Drops the Done rows and the answers of reads still running. */
function clearDone() {
  appliedDoneRequest = latestDoneRequest;
  useInboxStore.setState({ doneThreads: null, doneFailed: false });
}

export const useInboxStore = create<InboxState>()((set, get) => ({
  threads: [],
  loaded: false,
  snapshot: null,
  incoming: null,
  holdId: 0,
  announcedNew: new Set(),
  newItemKeys: () => {
    const { threads, incoming } = get();
    return [...heldNewItems(threads, incoming).versions.keys()];
  },
  newItemCount: () => {
    const { threads, incoming } = get();
    return heldNewItems(threads, incoming).versions.size;
  },
  hasNewUpdates: (rowKey) => {
    const { threads, incoming } = get();
    return heldNewItems(threads, incoming).rowKeys.has(rowKey);
  },
  showHeld: () => {
    set((state) => ({ threads: state.incoming ?? state.threads, incoming: null, announcedNew: new Set() }));
  },
  openedThread: null,
  doneThreads: null,
  doneFailed: false,
  pending: new Map(),
  visibleThreads: () => applyPending(get().threads, get().pending),
  lookupThreads: () => lookupThreads(get().threads, get().pending, get().doneThreads, get().openedThread),
  setPending: (rowKey, change) => set((state) => ({ pending: new Map(state.pending).set(rowKey, change) })),
  clearPending: (rowKey) =>
    set((state) => {
      const pending = new Map(state.pending);
      pending.delete(rowKey);
      return { pending };
    }),
  applyAction: async (kind, keys, { announce: announceResult = true } = {}) => {
    if (keys.length === 0) {
      return;
    }
    const targets: Target[] = keys.map((key) => ({ key, ...parseItemKey(key) }));
    const noun: Noun = targets.some((target) => target.category !== null) ? 'items' : 'threads';
    // Read without pending edits, so that a thread an earlier optimistic edit hid is still there.
    const shown = lookupThreads(get().threads, new Map(), get().doneThreads, get().openedThread);
    const unlisted = unlistedRows(new Set(targets.map((target) => target.rowKey)));
    const visibleByKey = new Map(
      get()
        .lookupThreads()
        .map((thread) => [thread.rowKey, thread])
    );
    const written = new Map<string, ThreadPatch | 'removed'>();
    for (const rowKey of new Set(targets.map((target) => target.rowKey))) {
      const thread = visibleByKey.get(rowKey);
      const change =
        thread === undefined
          ? null
          : patchFor(
              kind,
              thread,
              targets.filter((target) => target.rowKey === rowKey)
            );
      if (change !== null) {
        written.set(rowKey, change);
      }
    }
    const settle = writePending(written);

    const { failed: failedKeys, resolved } = await execute(kind, targets, shown);
    const failedTargets = targets.filter((target) => failedKeys.has(target.key));
    if (failedTargets.length > 0) {
      settle(failedTargets.map((target) => target.rowKey));
      useViewStore.getState().setFailure({ message: describeLocalFailure(kind, noun) });
    }

    const succeeded = targets.filter((target) => !failedKeys.has(target.key));
    if (succeeded.length === 0) {
      return;
    }
    const applyOutcomes = (threads: Thread[]) => resolved.reduce((next, { outcome, sent }) => (sent === null ? applyOutcome(next, outcome, kind) : applyItemOutcome(next, kind, sent, outcome)), threads);
    const succeededRows = new Set(succeeded.map((target) => target.rowKey));
    applyToSnapshots((current) =>
      applyOutcomes(
        withRows(
          current,
          unlisted.filter((row) => succeededRows.has(row.rowKey))
        )
      )
    );
    // Before settling, so a Done row doesn't flash its old state.
    await reloadDone();
    settle(succeeded.map((target) => target.rowKey));
    if (announceResult) {
      announce(SUCCESS_MESSAGES[kind](succeeded.length === 1 ? shownRow(shown, succeeded[0].rowKey).title : `${succeeded.length} ${noun}`));
    }
  },
  setReminder: (rowKey, dueAt) => changeReminder(rowKey, dueAt),
  removeReminder: (rowKey) => changeReminder(rowKey, null),
  markReminderSeen: async (rowKey) => {
    const { notificationIds } = shownRow(get().threads, rowKey);
    let outcome: ActionOutcome;
    try {
      outcome = await markReminderSeen(notificationIds);
    } catch {
      useViewStore.getState().setFailure({ message: describeReminderFailure('seen') });
      return;
    }
    applyToSnapshots((current) => applyOutcome(current, outcome, 'reminder'));
    await reloadDone();
  },
  load: async () => {
    // The rows may be another account's.
    clearDone();
    void reloadDone();
    try {
      const { inbox, threads } = await fetchLatestInbox();
      set(threads === null ? { loaded: true } : { threads, loaded: true, snapshot: 'shown', incoming: null, announcedNew: new Set() });
      return inbox;
    } catch (error) {
      set((state) => ({ loaded: true, snapshot: state.snapshot ?? 'missed' }));
      throw error;
    }
  },
  subscribe: async () => {
    const stopChanged = await onInboxChanged(async ({ source }) => {
      void reloadDone();
      let incoming: Thread[] | null;
      try {
        incoming = await fetchLatestThreads();
      } catch {
        // The next `inbox-changed` refetches; showing or announcing rows the list cannot load would mislead.
        // This read may have superseded the first one, which then never shows its rows.
        set((state) => ({ snapshot: state.snapshot ?? 'missed' }));
        return;
      }
      if (incoming === null) {
        return;
      }
      // Holding keeps rows still under a reader. On another screen nobody is reading them, right after sign-in the user is not reading yet, a page still being restored is not on screen, and after Refresh they asked for the change.
      if (useRestoreStore.getState().loading || !useWindowFocusStore.getState().focused || useViewStore.getState().screen !== 'inbox' || source !== 'sync') {
        set({ threads: incoming, snapshot: 'shown', incoming: null, announcedNew: new Set() });
        return;
      }
      const { openId } = useViewStore.getState();
      set((state) => ({ threads: takeSilentChanges(state.threads, incoming, openId), incoming, holdId: state.incoming === null ? state.holdId + 1 : state.holdId }));
      deselectRemoved();
      const found = [...heldNewItems(get().threads, incoming).versions.values()];
      if (found.some((version) => !get().announcedNew.has(version))) {
        set({ announcedNew: new Set(found) });
        announce(heldItemsMessage(`${found.length} new ${found.length === 1 ? 'notification' : 'notifications'}`));
      }
    });
    return () => {
      stopChanged();
    };
  },
}));

/**
 * Layers the changes over the snapshot while Rust saves them. Returns what drops the entries of the given rows, each only while it is
 * still the one written here, so a newer action on the same thread keeps its own.
 */
function writePending(written: Map<string, ThreadPatch | 'removed'>): (rowKeys: string[]) => void {
  if (written.size > 0) {
    useInboxStore.setState((state) => ({ pending: new Map([...state.pending, ...written]) }));
  }
  return (rowKeys) =>
    useInboxStore.setState((state) => {
      const pending = new Map(state.pending);
      for (const rowKey of rowKeys) {
        if (pending.get(rowKey) === written.get(rowKey)) {
          pending.delete(rowKey);
        }
      }
      return { pending };
    });
}

/** Applies what Rust saved to the shown rows and to the held snapshot, so loading held updates keeps it. */
function applyToSnapshots(apply: (threads: Thread[]) => Thread[]) {
  useInboxStore.setState((state) => ({ threads: apply(state.threads), incoming: state.incoming && apply(state.incoming) }));
}

/** Takes the thread's keys that left the list in view out of the selection. */
function deselectUnlisted(rowKey: string) {
  const view = useViewStore.getState();
  const { threads, pending, doneThreads } = useInboxStore.getState();
  const categories = shownCategories(usePreferencesStore.getState().sidebarRows);
  const listed = new Set(selectItems(listRows(threads, pending, doneThreads, view), { ...view, categories }).map((item) => item.key));
  const kept = [...view.selection].filter((key) => parseItemKey(key).rowKey !== rowKey || listed.has(key));
  if (kept.length < view.selection.size) {
    view.setSelection(new Set(kept));
  }
}

async function changeReminder(rowKey: string, dueAt: string | null) {
  const state = useInboxStore.getState();
  const row = shownRow(lookupThreads(state.threads, new Map(), state.doneThreads, state.openedThread), rowKey);
  const unlisted = unlistedRows(new Set([rowKey]));
  const settle = writePending(new Map([[rowKey, reminderChange(shownRow(state.lookupThreads(), rowKey), dueAt)]]));
  if (dueAt === null) {
    deselectUnlisted(rowKey);
  }
  let outcome: ActionOutcome;
  try {
    outcome = await (dueAt === null ? removeReminder(row.notificationIds) : setReminder(row.notificationIds, dueAt));
  } catch {
    settle([rowKey]);
    useViewStore.getState().setFailure({ message: describeReminderFailure(dueAt === null ? 'remove' : 'set') });
    return;
  }
  applyToSnapshots((current) => applyOutcome(withRows(current, unlisted), outcome, 'reminder'));
  await reloadDone();
  settle([rowKey]);
  announce(`${dueAt === null ? 'Reminder removed' : 'Reminder set'}: ${row.title}`);
}

// The open view moves to Inbox when its sidebar row turns Off, whether by its own switch, a parent's, or a backup import,
// so this lives with the stores and not in the sidebar component, which is not mounted while Settings shows.
usePreferencesStore.subscribe((state, previous) => {
  if (state.sidebarRows === previous.sidebarRows) {
    return;
  }
  const nav = useViewStore.getState().nav;
  const tree = buildNavTree(useInboxStore.getState().visibleThreads(), useSessionStore.getState().session?.account?.login);
  if (!isNavShown(nav, tree, state.sidebarRows)) {
    useViewStore.getState().setNav({ kind: 'inbox' });
  }
});

// The sidebar row of Reminders goes with the last reminder, whatever removed it, so the open list moves to Inbox.
useInboxStore.subscribe((state, previous) => {
  if (state.threads === previous.threads && state.pending === previous.pending) {
    return;
  }
  const view = useViewStore.getState();
  if (view.nav.kind === 'reminders' && !hasReminder(state.visibleThreads())) {
    view.setNav({ kind: 'inbox' });
  }
});

// The Done list's rows are read only while it is open. By kind, because opening the list again makes a new `nav`.
useViewStore.subscribe((state, previous) => {
  if (state.nav.kind === previous.nav.kind) {
    return;
  }
  if (state.nav.kind === 'done') {
    // A restored page reads it when it loads the inbox. A read before that would be dropped and its rows flash by.
    if (!useRestoreStore.getState().loading) {
      void reloadDone();
    }
  } else if (previous.nav.kind === 'done') {
    clearDone();
  }
});

// A held removal waits while its row or item is open, so it applies as soon as the reader leaves.
useViewStore.subscribe((state, previous) => {
  if (state.openId === previous.openId) {
    return;
  }
  const { threads, incoming, openedThread } = useInboxStore.getState();
  if (openedThread !== null && (state.openId === null || parseItemKey(state.openId).rowKey !== openedThread.rowKey)) {
    useInboxStore.setState({ openedThread: null });
  }
  if (incoming === null) {
    return;
  }
  const next = takeSilentChanges(threads, incoming, state.openId);
  if (next !== threads) {
    useInboxStore.setState({ threads: next });
    deselectRemoved();
  }
});
