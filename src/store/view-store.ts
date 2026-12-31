import { create } from 'zustand';
import type { AttentionCategory } from '../ipc/bindings/AttentionCategory';
import type { NewSince } from '../ipc/bindings/NewSince';
import type { Source } from '../ipc/bindings/Source';
import type { ThreadCheckStatus } from '../ipc/bindings/ThreadCheckStatus';
import { parseItemKey } from '../inbox/select-items';

export type NavKey = { kind: 'inbox' } | { kind: 'attention'; category?: AttentionCategory } | { kind: 'bookmarked' } | { kind: 'reminders' } | { kind: 'done' } | { kind: 'authored'; subject: 'pr' | 'issue' } | { kind: 'repo'; repo: string };

/** `other` is every subject that is not a pull request or an issue, such as a discussion, a release, or a CI run. */
export type TypeFilter = 'pull-request' | 'issue' | 'other';

/** Each pull request or issue has exactly one status, so a draft is not Open. */
export type StatusFilter = 'open' | 'draft' | 'merged' | 'completed' | 'closed';

/** An attention item is read or unread on its own, so it filters by its own read state, not its thread's. */
export type ReadFilter = 'read' | 'unread';

/** A thread opened by a GitHub App account is `bot`. Every other thread, including one with no author or not yet checked, is `people`. */
export type AuthorFilter = 'people' | 'bot';

/** The state of a thread's reminder, which the Reminders list filters by (`reminderState`). */
export type ReminderFilter = 'upcoming' | 'past';

/**
 * An empty array leaves that part unfiltered. Choices within a part combine with OR, and the parts combine with AND.
 * `teams` holds team handles (`org/slug`) and narrows a team list to the items that name one of them.
 */
export type ListFilters = {
  types: readonly TypeFilter[];
  statuses: readonly StatusFilter[];
  checks: readonly ThreadCheckStatus[];
  authors: readonly AuthorFilter[];
  readStates: readonly ReadFilter[];
  teams: readonly string[];
  reminders: readonly ReminderFilter[];
};

export const NO_FILTERS: ListFilters = { types: [], statuses: [], checks: [], authors: [], readStates: [], teams: [], reminders: [] };

/**
 * `blocked` is true when the app does not allow the action right now ("Can't …"), and absent when an attempt failed ("Couldn't …").
 * `action` is a fix the banner offers. The banner dismisses itself after running it.
 */
export type Failure = { message: string; blocked?: true; action?: { label: string; onAction: () => void } };

/**
 * Done or Read on the open thread alone, refused because it has new updates. The pane's new-updates banner says it in place of its usual text.
 * `holdId` is the inbox store's hold it was refused in, so updates held after those were shown start without it.
 */
export type NewUpdatesRefusal = { rowKey: string; holdId: number; message: string };

/** The open item the app already marked read, and whether that covered the whole thread or only the item's events. */
export type MarkedRead = { key: string; wholeThread: boolean };

/** The thread the reminder dialog is open on, by row key, with the list item and the control it was opened from, which get focus back. */
export type ReminderTarget = { rowKey: string; itemKey: string; opener: HTMLElement | null };

/** The Sidebar settings pages, one per part of the inbox sidebar that can be hidden. */
export type SidebarPage = 'bookmarked' | 'done' | 'priority' | 'repositories';

/** The Desktop alerts settings pages. Inbox and Done have none, because they have no alert of their own. Reminders has no Sidebar page, because its row shows whenever a reminder exists. */
export type AlertPage = Exclude<SidebarPage, 'done'> | 'reminders';

export type SettingsSection = 'general' | 'shortcuts' | 'data' | 'permissions' | 'about' | 'replace-token' | 'auto-done' | `alerts-${AlertPage}` | `sidebar-${SidebarPage}`;

/** One changelog type or blog section. */
export type NewsKindScope = { source: Source; kind: string };

/** A list in the news screen's left pane other than All posts. */
export type NewsScope = NewsKindScope | 'bookmarked';

/** The GitHub news screen's own view. A post is identified by its guid. An empty filter group leaves that part unfiltered. */
export type NewsView = {
  /** The list the left pane shows. `null` is All posts. */
  scope: NewsScope | null;
  query: string;
  /** `sources` applies only to the lists that mix both sources, All posts and Bookmarked. `labels` holds the post labels to show, such as Copilot. */
  filters: { sources: readonly Source[]; readStates: readonly ReadFilter[]; labels: readonly string[] };
  selection: Set<string>;
  focusedId: string | null;
  openId: string | null;
};

type ViewState = {
  screen: 'inbox' | 'settings' | 'news' | 'status';
  statusReturnScreen: 'inbox' | 'news';
  settingsReturnScreen: 'inbox' | 'news';
  settingsSection: SettingsSection;
  nav: NavKey;
  filters: ListFilters;
  query: string;
  scope: 'view' | 'all';
  /** `selection`, `focusedId`, and `openId` hold list item keys (see `ListItem`). */
  selection: Set<string>;
  focusedId: string | null;
  openId: string | null;
  news: NewsView;
  failure: Failure | null;
  newUpdatesRefusal: NewUpdatesRefusal | null;
  reminderDialog: ReminderTarget | null;
  paletteOpen: boolean;
  /** Whether the open thread's details drawer shows, and what gets focus back when it closes. */
  detailsOpen: boolean;
  detailsOpener: HTMLElement | null;
  /** What the user had seen of the open thread, captured when it opened and before marking it read. `since` is `null` when the thread had nothing new. Open on GitHub sends its time so the page opens at the first new event. */
  dividerSince: { rowKey: string; since: NewSince | null } | null;
  /** Written by the conversation pane, for a page that replaces this one. */
  markedRead: MarkedRead | null;
  /** The hidden runs the reader expanded in the open item, by first item id. Written for a page that replaces this one. */
  expandedRuns: { itemKey: string; ids: string[] } | null;
  /** Shows the Settings page. Without a section it keeps the one last shown. */
  openSettings: (section?: SettingsSection) => void;
  closeSettings: () => void;
  /** Shows the GitHub status page. */
  openStatus: () => void;
  closeStatus: () => void;
  /** `useNewsStore.open` shows the news screen, since opening it also marks its posts as seen. */
  closeNews: () => void;
  /** Clears the selection, whose posts may not be in the new type. The query and the filters stay, since a label such as Copilot spans every type, except the source choice, and the labels in a list that may have none of them. */
  setNewsScope: (scope: NewsScope | null) => void;
  /** `openList` for the news screen: shows the picked list and closes the open post. */
  openNewsList: (scope: NewsScope | null) => void;
  setNewsQuery: (query: string) => void;
  setNewsFilters: (filters: NewsView['filters']) => void;
  setNewsSelection: (selection: Set<string>) => void;
  setNewsFocusedId: (focusedId: string | null) => void;
  setNewsOpenId: (openId: string | null) => void;
  /**
   * Resets `scope` to `'view'`, clears `selection`, and clears every filter but the read state, which could hide a whole list: a type picked in Inbox would empty Your issues, where the Type group is hidden, and a Bots choice would empty it, where the Author group is hidden.
   * The query and the read state filter stay, since reading only unread threads is a mode the user keeps across lists.
   */
  setNav: (nav: NavKey) => void;
  /** Shows the list the user picked in the sidebar and closes the open thread, even when that list is already showing. */
  openList: (nav: NavKey) => void;
  setFilters: (filters: ListFilters) => void;
  setQuery: (query: string) => void;
  setScope: (scope: 'view' | 'all') => void;
  setSelection: (selection: Set<string>) => void;
  setFocusedId: (focusedId: string | null) => void;
  setOpenId: (openId: string | null) => void;
  setFailure: (failure: Failure | null) => void;
  setNewUpdatesRefusal: (refusal: NewUpdatesRefusal | null) => void;
  /** Takes a list item key. A reminder belongs to the whole thread, whichever of its items was picked. */
  openReminderDialog: (itemKey: string, opener: HTMLElement | null) => void;
  closeReminderDialog: () => void;
  openPalette: () => void;
  closePalette: () => void;
  openDetails: (opener: HTMLElement | null) => void;
  closeDetails: () => void;
  setDividerSince: (dividerSince: { rowKey: string; since: NewSince | null } | null) => void;
};

const INITIAL_NEWS_VIEW: NewsView = { scope: null, query: '', filters: { sources: [], readStates: [], labels: [] }, selection: new Set(), focusedId: null, openId: null };

export const useViewStore = create<ViewState>()((set, get) => ({
  screen: 'inbox',
  settingsReturnScreen: 'inbox',
  statusReturnScreen: 'inbox',
  settingsSection: 'general',
  nav: { kind: 'inbox' },
  filters: NO_FILTERS,
  query: '',
  scope: 'view',
  selection: new Set(),
  focusedId: null,
  openId: null,
  news: INITIAL_NEWS_VIEW,
  failure: null,
  newUpdatesRefusal: null,
  reminderDialog: null,
  paletteOpen: false,
  detailsOpen: false,
  detailsOpener: null,
  dividerSince: null,
  markedRead: null,
  expandedRuns: null,
  openSettings: (section) =>
    set((state) => ({
      screen: 'settings',
      settingsReturnScreen: state.screen === 'settings' || state.screen === 'status' ? state.settingsReturnScreen : state.screen,
      settingsSection: section ?? state.settingsSection,
    })),
  closeSettings: () => set((state) => ({ screen: state.settingsReturnScreen })),
  openStatus: () => set((state) => ({ screen: 'status', statusReturnScreen: state.screen === 'inbox' || state.screen === 'news' ? state.screen : state.statusReturnScreen })),
  closeStatus: () => set((state) => ({ screen: state.statusReturnScreen })),
  closeNews: () => set({ screen: 'inbox' }),
  setNewsScope: (scope) =>
    set((state) => {
      const { filters } = state.news;
      // Blog posts have no labels, and the few bookmarked posts may not have the chosen ones, so a label choice could hide the whole list.
      const labels = scope === 'bookmarked' || scope?.source === 'blog' ? [] : filters.labels;
      return { news: { ...state.news, scope, filters: { ...filters, sources: [], labels }, selection: new Set() } };
    }),
  openNewsList: (scope) => {
    get().setNewsScope(scope);
    get().setNewsOpenId(null);
  },
  setNewsQuery: (query) => set((state) => ({ news: { ...state.news, query } })),
  setNewsFilters: (filters) => set((state) => ({ news: { ...state.news, filters } })),
  setNewsSelection: (selection) => set((state) => ({ news: { ...state.news, selection } })),
  setNewsFocusedId: (focusedId) => set((state) => ({ news: { ...state.news, focusedId } })),
  setNewsOpenId: (openId) => set((state) => ({ news: { ...state.news, openId } })),
  setNav: (nav) => set((state) => ({ nav, scope: 'view', filters: { ...NO_FILTERS, readStates: state.filters.readStates }, selection: new Set() })),
  openList: (nav) => {
    get().setNav(nav);
    get().setOpenId(null);
  },
  setFilters: (filters) => set({ filters }),
  setQuery: (query) => set({ query }),
  setScope: (scope) => set({ scope }),
  setSelection: (selection) => set({ selection }),
  setFocusedId: (focusedId) => set({ focusedId }),
  // Leaving the thread ends its refusal, so the banner is blue again when the thread opens later.
  setOpenId: (openId) => set((state) => (state.openId === openId ? {} : { openId, newUpdatesRefusal: null, detailsOpen: false })),
  setFailure: (failure) => set({ failure }),
  setNewUpdatesRefusal: (newUpdatesRefusal) => set({ newUpdatesRefusal }),
  openReminderDialog: (itemKey, opener) => set({ reminderDialog: { rowKey: parseItemKey(itemKey).rowKey, itemKey, opener } }),
  closeReminderDialog: () => set({ reminderDialog: null }),
  openPalette: () => set({ paletteOpen: true }),
  closePalette: () => set({ paletteOpen: false }),
  openDetails: (opener) => set({ detailsOpen: true, detailsOpener: opener }),
  closeDetails: () => set({ detailsOpen: false }),
  setDividerSince: (dividerSince) => set({ dividerSince }),
}));
