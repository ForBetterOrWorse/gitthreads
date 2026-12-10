import type { UnlistenFn } from '@tauri-apps/api/event';
import { create } from 'zustand';
import { announce } from '../components/live-region/announce';
import type { Inbox } from '../ipc/bindings/Inbox';
import type { ActionOutcome } from '../ipc/bindings/ActionOutcome';
import type { Thread } from '../ipc/bindings/Thread';
import type { TriageKind } from '../ipc/bindings/TriageKind';
import type { AttentionCategory } from '../ipc/bindings/AttentionCategory';
import { clearAttention, getInbox, markDone, markRead, markUnread, setAttentionRead, setBookmarked, subscribe, unsubscribe } from '../ipc/commands';
import { isWholeThread } from '../inbox/home-of';
import { parseItemKey, selectItems, type ListItem } from '../inbox/select-items';
import { buildNavTree } from '../inbox/build-nav-tree';
import { isNavShown } from '../inbox/sidebar-rows';
import { usePreferencesStore } from './preferences-store';
import { useSessionStore } from './session-store';
import { NO_FILTERS, useViewStore } from './view-store';
import { useWindowFocusStore } from './window-focus-store';
import { onActionsFailed, onInboxChanged } from '../ipc/events';

export type ThreadPatch = Partial<Thread>;

/** Layers optimistic edits over the snapshot. Components memoize it on `threads` and `pending`. */
export function applyPending(threads: Thread[], pending: Map<string, ThreadPatch | 'removed'>): Thread[] {
  if (pending.size === 0) {
    return threads;
  }
  const visible: Thread[] = [];
  for (const thread of threads) {
    const change = pending.get(thread.id);
    if (change === 'removed') {
      continue;
    }
    visible.push(change ? { ...thread, ...change } : thread);
  }
  return visible;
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

/** "items" when the action targets attention items (a Need attention view), "threads" otherwise. */
type Noun = 'items' | 'threads';

const FAILURE_MESSAGES: Record<TriageKind, (noun: Noun) => string> = {
  done: (noun) => `Couldn't mark ${noun} as done. Try again later.`,
  read: (noun) => `Couldn't mark ${noun} as read. Try again later.`,
  unread: (noun) => `Couldn't mark ${noun} as unread. Try again later.`,
  unsubscribe: (noun) => `Couldn't unsubscribe from ${noun}. Try again later.`,
  subscribe: (noun) => `Couldn't subscribe to ${noun}. Try again later.`,
  bookmark: (noun) => `Couldn't bookmark ${noun}. Try again later.`,
  unbookmark: () => "Couldn't remove the bookmarks. Try again later.",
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
type Target = { key: string; threadId: string; category: AttentionCategory | null };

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
      // A bookmarked thread stays in the Bookmarked view as a Done thread.
      return thread.bookmarked ? { isDone: true, attention: [] } : 'removed';
    case 'read':
      if (category === null || isWholeThread(category)) {
        return { unread: false, attention: setItemsUnread(thread, () => true, false) };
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
      // A Done thread that loses its bookmark appears in no view.
      return thread.isDone ? 'removed' : { bookmarked: false };
    case 'unsubscribe':
      return { unsubscribed: true };
    case 'subscribe':
      return { unsubscribed: false };
  }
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

/** The ids of the events the list shows for one item, so the command touches only those. */
function shownEventIds(threads: Thread[], target: ItemTarget): string[] {
  const item = threads.find((thread) => thread.id === target.threadId)?.attention.find((candidate) => candidate.category === target.category);
  return item?.events.map((event) => event.id) ?? [];
}

/** How an outcome reaches the screen: as the result of one kind of action, or as a `restore` after GitHub refused queued actions. */
type OutcomeSource = TriageKind | 'restore';

/**
 * Copies the fields the action owns from a returned row onto the row the screen shows, and leaves everything else (title, `updatedAt`,
 * events, and the fields other actions own) as shown, so a returned row never reveals synced data the screen has not shown yet: the
 * returned row's read state may count held changes, so Bookmark or Unsubscribe must not copy it. An attention item is present
 * when the returned row has its category. A `restore` copies every action-owned field, since the refused actions are not named per row,
 * and also brings back items the screen no longer shows, because a refused Done clears them there.
 */
function takeOwnFields(shown: Thread, returned: Thread, source: OutcomeSource): Thread {
  switch (source) {
    case 'restore': {
      const shownItems = new Map(shown.attention.map((item) => [item.category, item]));
      const attention = returned.attention.map((item) => ({ ...(shownItems.get(item.category) ?? item), unread: item.unread }));
      return { ...shown, unread: returned.unread, isDone: returned.isDone, unsubscribed: returned.unsubscribed, bookmarked: returned.bookmarked, attention };
    }
    case 'done':
    case 'read':
    case 'unread': {
      const attention = shown.attention.flatMap((item) => {
        const current = returned.attention.find((candidate) => candidate.category === item.category);
        return current ? [{ ...item, unread: current.unread }] : [];
      });
      return { ...shown, unread: returned.unread, isDone: returned.isDone, attention };
    }
    case 'bookmark':
    case 'unbookmark':
      return { ...shown, bookmarked: returned.bookmarked };
    case 'subscribe':
    case 'unsubscribe':
      return { ...shown, unsubscribed: returned.unsubscribed };
  }
}

/** The order Rust lists threads in. */
function listsBefore(a: Thread, b: Thread): boolean {
  return a.updatedAt > b.updatedAt || (a.updatedAt === b.updatedAt && a.id < b.id);
}

/** A reverted row for a thread the screen no longer shows (a refused Done) comes back whole, at its place in the list order. */
function insertInOrder(threads: Thread[], thread: Thread): Thread[] {
  const index = threads.findIndex((candidate) => listsBefore(thread, candidate));
  return index === -1 ? [...threads, thread] : [...threads.slice(0, index), thread, ...threads.slice(index)];
}

function applyOutcome(threads: Thread[], outcome: ActionOutcome, source: OutcomeSource): Thread[] {
  const removed = new Set(outcome.removedThreadIds);
  const returnedById = new Map(outcome.threads.map((returned) => [returned.id, returned]));
  const taken = new Set<string>();
  let next: Thread[] = [];
  for (const thread of threads) {
    if (removed.has(thread.id)) {
      continue;
    }
    const returned = returnedById.get(thread.id);
    if (returned) {
      taken.add(thread.id);
      next.push(takeOwnFields(thread, returned, source));
    } else {
      next.push(thread);
    }
  }
  if (source === 'restore') {
    for (const returned of outcome.threads) {
      if (!taken.has(returned.id)) {
        next = insertInOrder(next, returned);
      }
    }
  }
  return next;
}

/** The events an item-scoped command was given. */
type SentEvents = { threadId: string; category: AttentionCategory; eventIds: string[] };

/**
 * Applies the outcome of an item-scoped command to the one item it targeted. The returned row lists every uncleared event of the
 * category, including events a held sync added, so it cannot stand for the item. Done removes the sent events and the item once none
 * remain. Read and Unread set the item's state when every event of the item was sent, and otherwise take the returned state, which
 * then also covers the events not sent. Thread fields stay as shown, since item commands do not change them.
 */
function applyItemOutcome(threads: Thread[], kind: TriageKind, sent: SentEvents, outcome: ActionOutcome): Thread[] {
  const returned = outcome.threads.find((thread) => thread.id === sent.threadId)?.attention.find((item) => item.category === sent.category);
  const sentIds = new Set(sent.eventIds);
  return threads.map((thread) => {
    if (thread.id !== sent.threadId) {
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
    try {
      const sent: SentEvents = { threadId: target.threadId, category: target.category, eventIds: shownEventIds(threads, target) };
      const outcome = await (kind === 'done' ? clearAttention(sent.threadId, sent.category, sent.eventIds) : setAttentionRead(sent.threadId, sent.category, kind === 'read', sent.eventIds));
      resolved.push({ outcome, sent });
    } catch {
      failed.add(target.key);
    }
  });
  const threadCall = async () => {
    if (threadTargets.length === 0) {
      return;
    }
    try {
      resolved.push({ outcome: await COMMANDS[kind]([...new Set(threadTargets.map((target) => target.threadId))]), sent: null });
    } catch {
      for (const target of threadTargets) {
        failed.add(target.key);
      }
    }
  };
  await Promise.all([...itemCalls, threadCall()]);
  return { failed, resolved };
}

/** Every key an action receives comes from a row of the snapshot, so a missing title is a bug. */
function threadTitle(titles: Map<string, string>, id: string): string {
  const title = titles.get(id);
  if (title === undefined) {
    throw new Error(`No thread ${id} in the inbox snapshot`);
  }
  return title;
}

function inboxItems(threads: Thread[]): ListItem[] {
  return selectItems(threads, { nav: { kind: 'inbox' }, filters: NO_FILTERS, query: '', scope: 'view' });
}

/** A value that changes when the item's activity does: an attention item's event ids, a thread item's `updatedAt`. */
function itemVersion(item: ListItem): string {
  return item.attention ? item.attention.events.map((event) => event.id).join(',') : item.thread.updatedAt;
}

/** True when `item` of the newest snapshot has activity that `shown`, the same item on screen (if any), lacks. */
function hasNewerActivity(item: ListItem, shown: ListItem | undefined): boolean {
  if (shown === undefined) {
    return true;
  }
  if (item.attention) {
    const shownEventIds = new Set(shown.attention?.events.map((event) => event.id));
    return item.attention.events.some((event) => !shownEventIds.has(event.id));
  }
  return item.thread.updatedAt > shown.thread.updatedAt;
}

/**
 * The new notifications of a held snapshot, as `<key>@<version>` by key, in Inbox order: Inbox list items of `incoming` that are
 * unread and absent from `shown` or have newer activity. A held change the user already read, such as a thread read on GitHub or
 * moved by the user's own comment, is shown with the rest when loaded but is not new.
 */
function newItems(shown: Thread[], incoming: Thread[]): Map<string, string> {
  const shownItems = new Map(inboxItems(shown).map((item) => [item.key, item]));
  const found = new Map<string, string>();
  for (const item of inboxItems(incoming)) {
    const unread = item.attention ? item.attention.unread : item.thread.unread;
    if (unread && hasNewerActivity(item, shownItems.get(item.key))) {
      found.set(item.key, `${item.key}@${itemVersion(item)}`);
    }
  }
  return found;
}

type HeldNewItems = { /** `<key>@<version>` by key, in Inbox order. */ versions: Map<string, string>; threadIds: Set<string> };

const NO_HELD_NEW_ITEMS: HeldNewItems = { versions: new Map(), threadIds: new Set() };

let heldCache: { threads: Thread[]; incoming: Thread[] | null; held: HeldNewItems } | null = null;

/**
 * The new items of the held snapshot and the ids of their threads. Computed once per `threads` and `incoming` pair: the pair is
 * compared by identity, so any change to either, however it is written, recomputes it, and reads in between share the result.
 */
function heldNewItems(threads: Thread[], incoming: Thread[] | null): HeldNewItems {
  if (incoming === null) {
    return NO_HELD_NEW_ITEMS;
  }
  if (heldCache === null || heldCache.threads !== threads || heldCache.incoming !== incoming) {
    const versions = newItems(threads, incoming);
    heldCache = { threads, incoming, held: { versions, threadIds: new Set([...versions.keys()].map((key) => parseItemKey(key).threadId)) } };
  }
  return heldCache.held;
}

function newItemsMessage(count: number, singleKeyShortcuts: boolean): string {
  const subject = `${count} new ${count === 1 ? 'notification' : 'notifications'}`;
  return singleKeyShortcuts ? `${subject}. Press N to load them.` : `${subject}. Go to Account and inbox updates to load them.`;
}

type InboxState = {
  /** The snapshot the screen shows. Sync status lives in `sync-store`. */
  threads: Thread[];
  /** Whether the first `load` has settled, with or without threads. Until then the list has nothing real to show. */
  loaded: boolean;
  /** The newest snapshot while the window is focused and a sync's changes are held back, else `null`. */
  incoming: Thread[] | null;
  /** The new notifications already announced, so the same items never announce twice. Emptied whenever `incoming` clears. */
  announcedNew: Set<string>;
  /** The keys of the new notifications in `incoming` (unread Inbox list items that are absent from `threads` or have newer activity), in Inbox order. */
  newItemKeys: () => string[];
  newItemCount: () => number;
  /** True when the thread has at least one new notification held: an update the user has not read. */
  hasNewUpdates: (threadId: string) => boolean;
  /** Shows the held snapshot, new notifications and read updates alike. Leaves navigation and focus to the caller. */
  showHeld: () => void;
  /** Optimistic edits layered over `threads` until the matching `inbox-changed` arrives. */
  pending: Map<string, ThreadPatch | 'removed'>;
  visibleThreads: () => Thread[];
  setPending: (id: string, change: ThreadPatch | 'removed') => void;
  clearPending: (id: string) => void;
  /**
   * Takes list item keys (see `ListItem`). Shows the change at once, calls Rust, and rolls back the items that failed
   * (or every item when a call rejects), with a failure message in the view store. For the items that succeeded, applies the fields
   * the action owns from the returned rows, then announces. GitHub's later refusal arrives as `actions-failed`.
   */
  applyAction: (kind: TriageKind, keys: string[], options?: TriageOptions) => Promise<void>;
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

export const useInboxStore = create<InboxState>()((set, get) => ({
  threads: [],
  loaded: false,
  incoming: null,
  announcedNew: new Set(),
  newItemKeys: () => {
    const { threads, incoming } = get();
    return [...heldNewItems(threads, incoming).versions.keys()];
  },
  newItemCount: () => {
    const { threads, incoming } = get();
    return heldNewItems(threads, incoming).versions.size;
  },
  hasNewUpdates: (threadId) => {
    const { threads, incoming } = get();
    return heldNewItems(threads, incoming).threadIds.has(threadId);
  },
  showHeld: () => {
    set((state) => ({ threads: state.incoming ?? state.threads, incoming: null, announcedNew: new Set() }));
  },
  pending: new Map(),
  visibleThreads: () => applyPending(get().threads, get().pending),
  setPending: (id, change) => set((state) => ({ pending: new Map(state.pending).set(id, change) })),
  clearPending: (id) =>
    set((state) => {
      const pending = new Map(state.pending);
      pending.delete(id);
      return { pending };
    }),
  applyAction: async (kind, keys, { announce: announceResult = true } = {}) => {
    if (keys.length === 0) {
      return;
    }
    const targets: Target[] = keys.map((key) => ({ key, ...parseItemKey(key) }));
    const noun: Noun = targets.some((target) => target.category !== null) ? 'items' : 'threads';
    // Read from the snapshot, which still holds a thread an earlier optimistic edit hid.
    const titles = new Map(get().threads.map((thread) => [thread.id, thread.title]));
    const byId = new Map(
      get()
        .visibleThreads()
        .map((thread) => [thread.id, thread])
    );
    const written = new Map<string, ThreadPatch | 'removed'>();
    for (const threadId of new Set(targets.map((target) => target.threadId))) {
      const thread = byId.get(threadId);
      const change =
        thread === undefined
          ? null
          : patchFor(
              kind,
              thread,
              targets.filter((target) => target.threadId === threadId)
            );
      if (change !== null) {
        written.set(threadId, change);
      }
    }
    if (written.size > 0) {
      set((state) => ({ pending: new Map([...state.pending, ...written]) }));
    }

    // Clears an entry only while it is still the one this call wrote, so a newer action on the same thread keeps its own.
    const settle = (threadIds: string[]) =>
      set((state) => {
        const pending = new Map(state.pending);
        for (const id of threadIds) {
          if (pending.get(id) === written.get(id)) {
            pending.delete(id);
          }
        }
        return { pending };
      });

    const { failed: failedKeys, resolved } = await execute(kind, targets, get().threads);
    const failedTargets = targets.filter((target) => failedKeys.has(target.key));
    if (failedTargets.length > 0) {
      settle(failedTargets.map((target) => target.threadId));
      useViewStore.getState().setFailure({ message: FAILURE_MESSAGES[kind](noun) });
    }

    const succeeded = targets.filter((target) => !failedKeys.has(target.key));
    if (succeeded.length === 0) {
      return;
    }
    const applyOutcomes = (threads: Thread[]) => resolved.reduce((next, { outcome, sent }) => (sent === null ? applyOutcome(next, outcome, kind) : applyItemOutcome(next, kind, sent, outcome)), threads);
    set((state) => ({ threads: applyOutcomes(state.threads), incoming: state.incoming && applyOutcomes(state.incoming) }));
    settle(succeeded.map((target) => target.threadId));
    if (announceResult) {
      announce(SUCCESS_MESSAGES[kind](succeeded.length === 1 ? threadTitle(titles, succeeded[0].threadId) : `${succeeded.length} ${noun}`));
    }
  },
  load: async () => {
    try {
      const { inbox, threads } = await fetchLatestInbox();
      set(threads === null ? { loaded: true } : { threads, loaded: true, incoming: null, announcedNew: new Set() });
      return inbox;
    } catch (error) {
      set({ loaded: true });
      throw error;
    }
  },
  subscribe: async () => {
    const stopChanged = await onInboxChanged(async ({ source }) => {
      let incoming: Thread[] | null;
      try {
        incoming = await fetchLatestThreads();
      } catch {
        // The next `inbox-changed` refetches; showing or announcing rows the list cannot load would mislead.
        return;
      }
      if (incoming === null) {
        return;
      }
      // Holding keeps rows still under a reader. Right after sign-in the user is not reading yet, and after Refresh they asked for the change.
      if (!useWindowFocusStore.getState().focused || source !== 'sync') {
        set({ threads: incoming, incoming: null, announcedNew: new Set() });
        return;
      }
      set({ incoming });
      const found = [...heldNewItems(get().threads, incoming).versions.values()];
      if (found.some((version) => !get().announcedNew.has(version))) {
        set({ announcedNew: new Set(found) });
        announce(newItemsMessage(found.length, usePreferencesStore.getState().singleKeyShortcuts));
      }
    });
    const stopFailed = await onActionsFailed((failed) => {
      set((state) => ({ threads: applyOutcome(state.threads, failed, 'restore'), incoming: state.incoming && applyOutcome(state.incoming, failed, 'restore') }));
      // The failure banner announces its own text when it shows.
      useViewStore.getState().setFailure({ message: FAILURE_MESSAGES[failed.kind]('threads') });
    });
    return () => {
      stopChanged();
      stopFailed();
    };
  },
}));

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
