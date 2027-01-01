import type { AttentionCategory } from '../ipc/bindings/AttentionCategory';
import type { Thread } from '../ipc/bindings/Thread';
import type { ThreadAttention } from '../ipc/bindings/ThreadAttention';
import type { ThreadReminder } from '../ipc/bindings/ThreadReminder';
import type { ListFilters, NavKey, ReadFilter, StatusFilter, TypeFilter } from '../store/view-store';
import { ATTENTION_ORDER } from './build-nav-tree';
import { shownCheckStatus } from './check-status';
import { homeOf, isThreadUnread } from './home-of';
import { reminderState, type ReminderState } from './reminder-state';

/**
 * One entry in a list. An attention item (`attention` set) is one thread's uncleared events of one category;
 * every other item is a whole thread. `key` is `<rowKey>:<category>` for the first and the thread's `rowKey` for the second, which
 * stays the same when the notifications behind the row change.
 */
export type ListItem = { key: string; thread: Thread; attention: ThreadAttention | null };

/** `categories` are the ones Settings leaves On. The Need attention lists hold no item of any other. */
type SelectOptions = { nav: NavKey; filters: ListFilters; query: string; scope: 'view' | 'all'; categories: readonly AttentionCategory[] };

export function itemKey({ rowKey }: Pick<Thread, 'rowKey'>, category: AttentionCategory | null | undefined): string {
  return category ? `${rowKey}:${category}` : rowKey;
}

/** Splits a list item key. Fails on a key with an unknown category, since only `itemKey` builds keys. */
export function parseItemKey(key: string): { rowKey: string; category: AttentionCategory | null } {
  const separator = key.indexOf(':');
  if (separator < 0) {
    return { rowKey: key, category: null };
  }
  const category = key.slice(separator + 1);
  if (!(ATTENTION_ORDER as string[]).includes(category)) {
    throw new Error(`Unknown attention category in list item key ${key}`);
  }
  return { rowKey: key.slice(0, separator), category: category as AttentionCategory };
}

/** The item a key names, looked up in every thread rather than one list. `null` when the thread or the attention item is gone. */
export function resolveItem(threads: Thread[], key: string): ListItem | null {
  const { rowKey, category } = parseItemKey(key);
  const thread = threads.find((candidate) => candidate.rowKey === rowKey);
  if (thread === undefined) {
    return null;
  }
  if (category === null) {
    return { key, thread, attention: null };
  }
  const attention = thread.attention.find((candidate) => candidate.category === category);
  return attention === undefined ? null : { key, thread, attention };
}

function parseTerms(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

function typeOf(thread: Thread): TypeFilter {
  switch (thread.subjectType) {
    case 'PullRequest':
      return 'pull-request';
    case 'Issue':
      return 'issue';
    default:
      return 'other';
  }
}

/**
 * Only pull requests and issues have a status. One not checked yet (`NULL` state) is Open,
 * and a closed issue without a completed reason is Closed.
 */
function statusOf(thread: Thread): StatusFilter | null {
  const type = typeOf(thread);
  if (type === 'other') {
    return null;
  }
  switch (thread.subjectState) {
    case null:
    case 'open':
      return thread.isDraft ? 'draft' : 'open';
    case 'merged':
      return 'merged';
    case 'closed':
      return type === 'issue' && thread.closeReason === 'completed' ? 'completed' : 'closed';
  }
}

function matchesFilters(thread: Thread, { types, statuses, checks, authors }: ListFilters): boolean {
  if (types.length > 0 && !types.includes(typeOf(thread))) {
    return false;
  }
  if (authors.length > 0 && !authors.includes(thread.openedByBot ? 'bot' : 'people')) {
    return false;
  }
  if (checks.length > 0) {
    const checkStatus = shownCheckStatus(thread);
    if (checkStatus === null || !checks.includes(checkStatus)) {
      return false;
    }
  }
  if (statuses.length === 0) {
    return true;
  }
  const status = statusOf(thread);
  return status !== null && statuses.includes(status);
}

function matchesReadState(unread: boolean, readStates: readonly ReadFilter[]): boolean {
  return readStates.length === 0 || readStates.includes(unread ? 'unread' : 'read');
}

/** An item whose teams are unknown matches no team. */
function matchesTeams(attention: ThreadAttention, teams: readonly string[]): boolean {
  return teams.length === 0 || attention.teams.some((team) => teams.includes(team));
}

/** Mentioned your team and Requested team review, whose items name the user's teams. */
export function isTeamList(nav: NavKey): nav is { kind: 'attention'; category: 'team-mention' | 'team-review-requested' } {
  return nav.kind === 'attention' && (nav.category === 'team-mention' || nav.category === 'team-review-requested');
}

/** The teams a team list's items name, sorted, so the Filter menu can offer them. Empty for every other list. */
export function teamsInList(threads: Thread[], nav: NavKey): string[] {
  if (!isTeamList(nav)) {
    return [];
  }
  const teams = new Set<string>();
  for (const thread of threads) {
    if (thread.isDone) {
      continue;
    }
    for (const attention of thread.attention) {
      if (attention.category === nav.category) {
        attention.teams.forEach((team) => teams.add(team));
      }
    }
  }
  return [...teams].sort();
}

function matchesThreadNav(thread: Thread, nav: Exclude<NavKey, { kind: 'attention' }>): boolean {
  switch (nav.kind) {
    case 'inbox':
      return !thread.isDone;
    case 'bookmarked':
      return thread.bookmarked;
    case 'reminders':
      return thread.reminder !== null;
    case 'done':
      return thread.isDone;
    case 'repo':
      return !thread.isDone && thread.repoFullName === nav.repo && homeOf(thread) === 'repo';
    case 'authored':
      return !thread.isDone && homeOf(thread) === (nav.subject === 'pr' ? 'your-prs' : 'your-issues');
  }
}

/** `123` or `#123` names the thread with that number. Matching is exact, so `#12` does not match #123. */
function matchesNumber(thread: Thread, term: string): boolean {
  const digits = term.startsWith('#') ? term.slice(1) : term;
  return /^\d+$/.test(digits) && thread.number === Number(digits);
}

/** Each term must be part of the title or the advisory ID, or name the thread's number. */
function matchesQuery(thread: Thread, terms: string[]): boolean {
  const title = thread.title.toLowerCase();
  const advisoryId = thread.advisoryId?.toLowerCase() ?? '';
  return terms.every((term) => title.includes(term) || advisoryId.includes(term) || matchesNumber(thread, term));
}

function byNewest(a: string, b: string): number {
  return a < b ? 1 : a > b ? -1 : 0;
}

type AttentionListItem = ListItem & { attention: ThreadAttention };

function attentionItems(threads: Thread[], categories: readonly AttentionCategory[], filters: ListFilters, terms: string[]): AttentionListItem[] {
  const items: AttentionListItem[] = [];
  for (const thread of threads) {
    if (thread.isDone || !matchesFilters(thread, filters) || !matchesQuery(thread, terms)) {
      continue;
    }
    for (const attention of thread.attention) {
      if (categories.includes(attention.category) && matchesReadState(attention.unread, filters.readStates) && matchesTeams(attention, filters.teams)) {
        items.push({ key: itemKey(thread, attention.category), thread, attention });
      }
    }
  }
  return items;
}

/** Whether an item draws as unread: an attention item by its own events, a thread item by the whole thread. */
export function isItemUnread(item: ListItem): boolean {
  return item.attention ? item.attention.unread : isThreadUnread(item.thread);
}

function threadItems(threads: Thread[], matches: (thread: Thread) => boolean, filters: ListFilters, terms: string[]): ListItem[] {
  return threads
    .filter((thread) => matches(thread) && matchesReadState(isThreadUnread(thread), filters.readStates) && matchesFilters(thread, filters) && matchesQuery(thread, terms))
    .map((thread) => ({ key: itemKey(thread, null), thread, attention: null }));
}

const REMINDER_ORDER: readonly ReminderState[] = ['due', 'upcoming', 'opened'];

/** Due first, the most recently due on top, then upcoming, the soonest on top, then opened, the last to leave on top. */
function byReminder(a: ThreadReminder, b: ThreadReminder): number {
  const state = reminderState(a);
  const byState = REMINDER_ORDER.indexOf(state) - REMINDER_ORDER.indexOf(reminderState(b));
  if (byState !== 0) {
    return byState;
  }
  switch (state) {
    case 'due':
      return Date.parse(b.dueAt) - Date.parse(a.dueAt);
    case 'upcoming':
      return Date.parse(a.dueAt) - Date.parse(b.dueAt);
    case 'opened':
      return Date.parse(b.leavesAt as string) - Date.parse(a.leavesAt as string);
  }
}

function reminderItems(threads: Thread[], filters: ListFilters, terms: string[]): ListItem[] {
  const { reminders } = filters;
  const matches = (thread: Thread) => thread.reminder !== null && (reminders.length === 0 || reminders.includes(reminderState(thread.reminder) === 'upcoming' ? 'upcoming' : 'past'));
  // Every item's thread has a reminder, or it would not have matched.
  return threadItems(threads, matches, filters, terms).sort((a, b) => byReminder(a.thread.reminder as ThreadReminder, b.thread.reminder as ThreadReminder));
}

/** Whether the list on screen is Reminders. A search of all repositories started there is not. */
export function showsReminders(nav: NavKey, scope: 'view' | 'all', query: string): boolean {
  return nav.kind === 'reminders' && !(scope === 'all' && query.trim() !== '');
}

/** Whether the list on screen is Done. A search of all repositories started there is not. */
export function showsDone(nav: NavKey, scope: 'view' | 'all', query: string): boolean {
  return nav.kind === 'done' && !(scope === 'all' && query.trim() !== '');
}

/** An attention item is as new as its latest event, a thread item as its thread's last real update (`activityAt`, which housekeeping does not move). */
export function itemTime(item: ListItem): string {
  return item.attention?.latestEventAt ?? item.thread.activityAt;
}

/**
 * Attention views give one item per uncleared attention item of an On category, and the other views one item per thread. Inbox gives every non-Done
 * thread once, Bookmarked every bookmarked thread, Reminders every thread with a reminder, Done or not, and Done every Done thread; the
 * rest give the threads whose home is that list. Reminders is ordered by reminder (`byReminder`), and every other list newest first.
 * Searching all repositories gives every non-Done thread once.
 * The filters apply to every view but Reminders and Done. Reminders takes only Type and Reminder, and a search of all repositories
 * started there only Type. Done, and a search started there, takes Type, Status, and Author. An attention item filters by its thread's type and status, and by its own read state and teams.
 */
export function selectItems(threads: Thread[], options: SelectOptions): ListItem[] {
  const { nav, filters, query, scope, categories } = options;
  const terms = parseTerms(query);
  // The other filters are hidden in Reminders, and one carried over from another list must not narrow what the user can't clear.
  let applied = filters;
  if (nav.kind === 'reminders') {
    applied = { ...filters, statuses: [], checks: [], authors: [], readStates: [] };
  } else if (nav.kind === 'done') {
    applied = { ...filters, checks: [], readStates: [] };
  }
  if (showsReminders(nav, scope, query)) {
    return reminderItems(threads, applied, terms);
  }
  let items: ListItem[];
  if (scope === 'all' && terms.length > 0) {
    items = threadItems(threads, (thread) => !thread.isDone, applied, terms);
  } else if (nav.kind === 'attention') {
    const listed = nav.category === undefined ? categories : categories.filter((category) => category === nav.category);
    items = attentionItems(threads, listed, applied, terms);
  } else {
    items = threadItems(threads, (thread) => matchesThreadNav(thread, nav), applied, terms);
  }
  return items.sort((a, b) => byNewest(itemTime(a), itemTime(b)));
}

export type ListNoun = 'item' | 'thread';

/** UI copy calls an entry an item in the Need attention views, and a thread in every other view, including Inbox and a search of all repositories. */
export function listNoun(nav: NavKey, scope: 'view' | 'all', query: string): ListNoun {
  return nav.kind === 'attention' && !(scope === 'all' && query.trim() !== '') ? 'item' : 'thread';
}

export function showsRepoName(nav: NavKey, scope: 'view' | 'all', query: string): boolean {
  if (scope === 'all' && query.trim() !== '') {
    return true;
  }
  return nav.kind !== 'repo';
}
