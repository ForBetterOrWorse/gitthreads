import type { AttentionCategory } from '../ipc/bindings/AttentionCategory';
import type { Thread } from '../ipc/bindings/Thread';
import type { ThreadAttention } from '../ipc/bindings/ThreadAttention';
import type { ListFilters, NavKey, ReadFilter, StatusFilter, TypeFilter } from '../store/view-store';
import { ATTENTION_ORDER } from './build-nav-tree';
import { homeOf } from './home-of';

/**
 * One entry in a list. An attention item (`attention` set) is one thread's uncleared events of one category;
 * every other item is a whole thread. `key` is `<threadId>:<category>` for the first and the thread id for the second.
 */
export type ListItem = { key: string; thread: Thread; attention: ThreadAttention | null };

type SelectOptions = { nav: NavKey; filters: ListFilters; query: string; scope: 'view' | 'all' };

export function itemKey(threadId: string, category: AttentionCategory | null | undefined): string {
  return category ? `${threadId}:${category}` : threadId;
}

/** Splits a list item key. Fails on a key with an unknown category, since only `itemKey` builds keys. */
export function parseItemKey(key: string): { threadId: string; category: AttentionCategory | null } {
  const separator = key.indexOf(':');
  if (separator < 0) {
    return { threadId: key, category: null };
  }
  const category = key.slice(separator + 1);
  if (!(ATTENTION_ORDER as string[]).includes(category)) {
    throw new Error(`Unknown attention category in list item key ${key}`);
  }
  return { threadId: key.slice(0, separator), category: category as AttentionCategory };
}

/** The item a key names, looked up in every thread rather than one list. `null` when the thread or the attention item is gone. */
export function resolveItem(threads: Thread[], key: string): ListItem | null {
  const { threadId, category } = parseItemKey(key);
  const thread = threads.find((candidate) => candidate.id === threadId);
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

function matchesFilters(thread: Thread, { types, statuses, authors }: ListFilters): boolean {
  if (types.length > 0 && !types.includes(typeOf(thread))) {
    return false;
  }
  if (authors.length > 0 && !authors.includes(thread.openedByBot ? 'bot' : 'people')) {
    return false;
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

/** Mentioned your team and Requested your team's review, whose items name the user's teams. */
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
      return !thread.isDone && homeOf(thread) !== 'attention';
    case 'bookmarked':
      return thread.bookmarked;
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

/** Each term must be part of the title or name the thread's number. */
function matchesQuery(thread: Thread, terms: string[]): boolean {
  const title = thread.title.toLowerCase();
  return terms.every((term) => title.includes(term) || matchesNumber(thread, term));
}

function byNewest(a: string, b: string): number {
  return a < b ? 1 : a > b ? -1 : 0;
}

type AttentionListItem = ListItem & { attention: ThreadAttention };

function attentionItems(threads: Thread[], category: AttentionCategory | undefined, filters: ListFilters, terms: string[]): AttentionListItem[] {
  const items: AttentionListItem[] = [];
  for (const thread of threads) {
    if (thread.isDone || !matchesFilters(thread, filters) || !matchesQuery(thread, terms)) {
      continue;
    }
    for (const attention of thread.attention) {
      if ((category === undefined || attention.category === category) && matchesReadState(attention.unread, filters.readStates) && matchesTeams(attention, filters.teams)) {
        items.push({ key: itemKey(thread.id, attention.category), thread, attention });
      }
    }
  }
  return items;
}

function threadItems(threads: Thread[], matches: (thread: Thread) => boolean, filters: ListFilters, terms: string[]): ListItem[] {
  return threads.filter((thread) => matches(thread) && matchesReadState(thread.unread, filters.readStates) && matchesFilters(thread, filters) && matchesQuery(thread, terms)).map((thread) => ({ key: thread.id, thread, attention: null }));
}

/** Lower ranks win: an unread attention item, then an unread thread, then a read attention item, then a read thread. */
function rank(item: ListItem): number {
  const unread = item.attention ? item.attention.unread : item.thread.unread;
  return (unread ? 0 : 2) + (item.attention ? 0 : 1);
}

function attentionOrder(item: ListItem): number {
  return item.attention ? ATTENTION_ORDER.indexOf(item.attention.category) : -1;
}

/** Keeps the best item of each thread, so a thread shows once. */
function onePerThread(items: ListItem[]): ListItem[] {
  const best = new Map<string, ListItem>();
  for (const item of items) {
    const current = best.get(item.thread.id);
    if (current === undefined || rank(item) < rank(current) || (rank(item) === rank(current) && attentionOrder(item) < attentionOrder(current))) {
      best.set(item.thread.id, item);
    }
  }
  return [...best.values()];
}

/** An attention item is as new as its latest event, a thread item as its thread's last update. */
export function itemTime(item: ListItem): string {
  return item.attention?.latestEventAt ?? item.thread.updatedAt;
}

/**
 * Attention views give one item per uncleared attention item, and the other views one item per thread whose home is that list.
 * Inbox gives one item per thread: its unread attention item, else its unread thread item, else its read attention item, else its
 * thread item, so a thread with a mention shows once. Every list is newest first. Searching all repositories gives every non-Done thread once.
 * The filters apply to every view. An attention item filters by its thread's type and status, and by its own read state and teams.
 */
export function selectItems(threads: Thread[], options: SelectOptions): ListItem[] {
  const { nav, filters, query, scope } = options;
  const terms = parseTerms(query);
  let items: ListItem[];
  if (scope === 'all' && terms.length > 0) {
    items = threadItems(threads, (thread) => !thread.isDone, filters, terms);
  } else if (nav.kind === 'attention') {
    items = attentionItems(threads, nav.category, filters, terms);
  } else {
    items = threadItems(threads, (thread) => matchesThreadNav(thread, nav), filters, terms);
    if (nav.kind === 'inbox') {
      items = onePerThread([...items, ...attentionItems(threads, undefined, filters, terms)]);
    }
  }
  return items.sort((a, b) => byNewest(itemTime(a), itemTime(b)));
}

export type ListNoun = 'item' | 'thread';

/** UI copy calls an entry an item in Inbox and the Need attention views, and a thread in every other view, including a search of all repositories. */
export function listNoun(nav: NavKey, scope: 'view' | 'all', query: string): ListNoun {
  return (nav.kind === 'inbox' || nav.kind === 'attention') && !(scope === 'all' && query.trim() !== '') ? 'item' : 'thread';
}

export function showsRepoName(nav: NavKey, scope: 'view' | 'all', query: string): boolean {
  if (scope === 'all' && query.trim() !== '') {
    return true;
  }
  return nav.kind !== 'repo';
}
