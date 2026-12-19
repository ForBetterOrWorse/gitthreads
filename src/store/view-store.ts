import { create } from 'zustand';
import type { AttentionCategory } from '../ipc/bindings/AttentionCategory';
import type { Source } from '../ipc/bindings/Source';

export type NavKey = { kind: 'inbox' } | { kind: 'attention'; category?: AttentionCategory } | { kind: 'bookmarked' } | { kind: 'authored'; subject: 'pr' | 'issue' } | { kind: 'repo'; repo: string };

/** `other` is every subject that is not a pull request or an issue, such as a discussion, a release, or a CI run. */
export type TypeFilter = 'pull-request' | 'issue' | 'other';

/** Each pull request or issue has exactly one status, so a draft is not Open. */
export type StatusFilter = 'open' | 'draft' | 'merged' | 'completed' | 'closed';

/** An attention item is read or unread on its own, so it filters by its own read state, not its thread's. */
export type ReadFilter = 'read' | 'unread';

/** A thread opened by a GitHub App account is `bot`. Every other thread, including one with no author or not yet checked, is `people`. */
export type AuthorFilter = 'people' | 'bot';

/**
 * An empty array leaves that part unfiltered. Choices within a part combine with OR, and the parts combine with AND.
 * `teams` holds team handles (`org/slug`) and narrows a team list to the items that name one of them.
 */
export type ListFilters = { types: readonly TypeFilter[]; statuses: readonly StatusFilter[]; authors: readonly AuthorFilter[]; readStates: readonly ReadFilter[]; teams: readonly string[] };

export const NO_FILTERS: ListFilters = { types: [], statuses: [], authors: [], readStates: [], teams: [] };

/**
 * `blocked` is true when the app does not allow the action right now ("Can't …"), and absent when an attempt failed ("Couldn't …").
 * `action` is a fix the banner offers. The banner dismisses itself after running it.
 */
export type Failure = { message: string; blocked?: true; action?: { label: string; onAction: () => void } };

/**
 * Done or Read on the open thread alone, refused because it has new updates. The pane's new-updates banner says it in place of its usual text.
 * `holdId` is the inbox store's hold it was refused in, so updates held after those were shown start without it.
 */
export type NewUpdatesRefusal = { threadId: string; holdId: number; message: string };

/** The Desktop alerts pages, one per part of the inbox sidebar. */
export type AlertPage = 'priority' | 'viewer' | 'organizations' | 'people';

export type AutoDonePage = 'you' | 'people' | 'bots';

export type SettingsSection = 'general' | 'data' | 'permissions' | 'about' | 'replace-token' | `auto-done-${AutoDonePage}` | `alerts-${AlertPage}` | `sidebar-${AlertPage}`;

/** The GitHub news screen's own view. A post is identified by its guid. An empty `readStates` or `labels` leaves that part unfiltered. */
export type NewsView = {
  /** The source the left pane shows. */
  source: Source;
  /** A changelog type or blog section within `source`. `null` is all of that source's posts. */
  kind: string | null;
  query: string;
  /** `labels` holds the post labels to show, such as Copilot. */
  filters: { readStates: readonly ReadFilter[]; labels: readonly string[] };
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
  /** Tree item ids of the expanded sidebar parents: `attention` (Need attention) and `owner:<login>`. */
  expandedNavParents: Set<string>;
  news: NewsView;
  failure: Failure | null;
  newUpdatesRefusal: NewUpdatesRefusal | null;
  /** The open thread's unread anchor, captured when it opened and before marking it read. `since` is `null` when the thread had nothing new. Open on GitHub sends it so the page opens at the first new event. */
  dividerSince: { threadId: string; since: string | null } | null;
  /** Shows the Settings page. Without a section it keeps the one last shown. */
  openSettings: (section?: SettingsSection) => void;
  closeSettings: () => void;
  /** Shows the GitHub status page. */
  openStatus: () => void;
  closeStatus: () => void;
  /** `useNewsStore.open` shows the news screen, since opening it also marks its posts as seen. */
  closeNews: () => void;
  /** Clears the selection, whose posts may not be in the new type. The query and the filters stay, since a label such as Copilot spans every type, except the labels when the source changes. */
  setNewsScope: (source: Source, kind: string | null) => void;
  setNewsQuery: (query: string) => void;
  setNewsFilters: (filters: NewsView['filters']) => void;
  setNewsSelection: (selection: Set<string>) => void;
  setNewsFocusedId: (focusedId: string | null) => void;
  setNewsOpenId: (openId: string | null) => void;
  /**
   * Resets `scope` to `'view'`, clears `selection`, and clears the type, status, and author filters, which could hide a whole list: a type picked in Inbox would empty Your issues, where the Type group is hidden, and a Bots choice would empty it, where the Author group is hidden.
   * The query and the read state filter stay, since reading only unread threads is a mode the user keeps across lists, as in an email app.
   */
  setNav: (nav: NavKey) => void;
  setFilters: (filters: ListFilters) => void;
  setQuery: (query: string) => void;
  setScope: (scope: 'view' | 'all') => void;
  setSelection: (selection: Set<string>) => void;
  setFocusedId: (focusedId: string | null) => void;
  setOpenId: (openId: string | null) => void;
  setNavParentExpanded: (id: string, expanded: boolean) => void;
  setFailure: (failure: Failure | null) => void;
  setNewUpdatesRefusal: (refusal: NewUpdatesRefusal | null) => void;
  setDividerSince: (dividerSince: { threadId: string; since: string | null } | null) => void;
};

const INITIAL_NEWS_VIEW: NewsView = { source: 'changelog', kind: null, query: '', filters: { readStates: [], labels: [] }, selection: new Set(), focusedId: null, openId: null };

export const useViewStore = create<ViewState>()((set) => ({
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
  expandedNavParents: new Set(),
  news: INITIAL_NEWS_VIEW,
  failure: null,
  newUpdatesRefusal: null,
  dividerSince: null,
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
  setNewsScope: (source, kind) =>
    set((state) => {
      const { filters } = state.news;
      // The labels belong to one source, so switching source drops them and a stale choice can't hide every post.
      return { news: { ...state.news, source, kind, filters: source === state.news.source ? filters : { ...filters, labels: [] }, selection: new Set() } };
    }),
  setNewsQuery: (query) => set((state) => ({ news: { ...state.news, query } })),
  setNewsFilters: (filters) => set((state) => ({ news: { ...state.news, filters } })),
  setNewsSelection: (selection) => set((state) => ({ news: { ...state.news, selection } })),
  setNewsFocusedId: (focusedId) => set((state) => ({ news: { ...state.news, focusedId } })),
  setNewsOpenId: (openId) => set((state) => ({ news: { ...state.news, openId } })),
  setNav: (nav) => set((state) => ({ nav, scope: 'view', filters: { ...NO_FILTERS, readStates: state.filters.readStates }, selection: new Set() })),
  setFilters: (filters) => set({ filters }),
  setQuery: (query) => set({ query }),
  setScope: (scope) => set({ scope }),
  setSelection: (selection) => set({ selection }),
  setFocusedId: (focusedId) => set({ focusedId }),
  // Leaving the thread ends its refusal, so the banner is blue again when the thread opens later.
  setOpenId: (openId) => set((state) => ({ openId, newUpdatesRefusal: state.openId === openId ? state.newUpdatesRefusal : null })),
  setNavParentExpanded: (id, expanded) =>
    set((state) => {
      const expandedNavParents = new Set(state.expandedNavParents);
      if (expanded) {
        expandedNavParents.add(id);
      } else {
        expandedNavParents.delete(id);
      }
      return { expandedNavParents };
    }),
  setFailure: (failure) => set({ failure }),
  setNewUpdatesRefusal: (newUpdatesRefusal) => set({ newUpdatesRefusal }),
  setDividerSince: (dividerSince) => set({ dividerSince }),
}));
