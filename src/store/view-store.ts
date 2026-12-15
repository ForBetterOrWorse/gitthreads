import { create } from 'zustand';
import type { AttentionCategory } from '../ipc/bindings/AttentionCategory';

export type NavKey = { kind: 'inbox' } | { kind: 'attention'; category?: AttentionCategory } | { kind: 'bookmarked' } | { kind: 'authored'; subject: 'pr' | 'issue' } | { kind: 'repo'; repo: string };

/** `other` is every subject that is not a pull request or an issue, such as a discussion, a release, or a CI run. */
export type TypeFilter = 'pull-request' | 'issue' | 'other';

/** Each pull request or issue has exactly one status, so a draft is not Open. */
export type StatusFilter = 'open' | 'draft' | 'merged' | 'completed' | 'closed';

/** An attention item is read or unread on its own, so it filters by its own read state, not its thread's. */
export type ReadFilter = 'read' | 'unread';

/** A thread opened by a GitHub App account is `bot`. Every other thread, including one with no author or not yet checked, is `people`. */
export type AuthorFilter = 'people' | 'bot';

/** An empty array leaves that part unfiltered. Choices within a part combine with OR, and the parts combine with AND. */
export type ListFilters = { types: readonly TypeFilter[]; statuses: readonly StatusFilter[]; authors: readonly AuthorFilter[]; readStates: readonly ReadFilter[] };

export const NO_FILTERS: ListFilters = { types: [], statuses: [], authors: [], readStates: [] };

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

export type SettingsSection = 'general' | 'data' | 'about' | 'replace-token' | `auto-done-${AutoDonePage}` | `alerts-${AlertPage}` | `sidebar-${AlertPage}`;

/** The GitHub changelog screen's own view. A post is identified by its guid. An empty `readStates` or `products` leaves that part unfiltered. */
export type ChangelogView = {
  /** The post type the left pane shows. `null` is All updates. */
  kind: string | null;
  query: string;
  /** `products` holds the labels to show, such as Copilot. */
  filters: { readStates: readonly ReadFilter[]; products: readonly string[] };
  selection: Set<string>;
  focusedId: string | null;
  openId: string | null;
};

type ViewState = {
  screen: 'inbox' | 'settings' | 'changelog';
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
  changelog: ChangelogView;
  failure: Failure | null;
  newUpdatesRefusal: NewUpdatesRefusal | null;
  /** The open thread's unread anchor, captured when it opened and before marking it read. `since` is `null` when the thread had nothing new. Open on GitHub sends it so the page opens at the first new event. */
  dividerSince: { threadId: string; since: string | null } | null;
  /** Shows the Settings page. Without a section it keeps the one last shown. */
  openSettings: (section?: SettingsSection) => void;
  closeSettings: () => void;
  /** `useChangelogStore.open` shows the changelog screen, since opening it also marks its posts as seen. */
  closeChangelog: () => void;
  /** Clears the selection, whose posts may not be in the new type. The query and the filters stay, since a label such as Copilot spans every type. */
  setChangelogKind: (kind: string | null) => void;
  setChangelogQuery: (query: string) => void;
  setChangelogFilters: (filters: ChangelogView['filters']) => void;
  setChangelogSelection: (selection: Set<string>) => void;
  setChangelogFocusedId: (focusedId: string | null) => void;
  setChangelogOpenId: (openId: string | null) => void;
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

const INITIAL_CHANGELOG_VIEW: ChangelogView = { kind: null, query: '', filters: { readStates: [], products: [] }, selection: new Set(), focusedId: null, openId: null };

export const useViewStore = create<ViewState>()((set) => ({
  screen: 'inbox',
  settingsSection: 'general',
  nav: { kind: 'inbox' },
  filters: NO_FILTERS,
  query: '',
  scope: 'view',
  selection: new Set(),
  focusedId: null,
  openId: null,
  expandedNavParents: new Set(),
  changelog: INITIAL_CHANGELOG_VIEW,
  failure: null,
  newUpdatesRefusal: null,
  dividerSince: null,
  openSettings: (section) => set((state) => ({ screen: 'settings', settingsSection: section ?? state.settingsSection })),
  closeSettings: () => set({ screen: 'inbox' }),
  closeChangelog: () => set({ screen: 'inbox' }),
  setChangelogKind: (kind) => set((state) => ({ changelog: { ...state.changelog, kind, selection: new Set() } })),
  setChangelogQuery: (query) => set((state) => ({ changelog: { ...state.changelog, query } })),
  setChangelogFilters: (filters) => set((state) => ({ changelog: { ...state.changelog, filters } })),
  setChangelogSelection: (selection) => set((state) => ({ changelog: { ...state.changelog, selection } })),
  setChangelogFocusedId: (focusedId) => set((state) => ({ changelog: { ...state.changelog, focusedId } })),
  setChangelogOpenId: (openId) => set((state) => ({ changelog: { ...state.changelog, openId } })),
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
