import { create } from 'zustand';
import type { AttentionCategory } from '../ipc/bindings/AttentionCategory';

export type NavKey = { kind: 'inbox' } | { kind: 'attention'; category?: AttentionCategory } | { kind: 'bookmarked' } | { kind: 'authored'; subject: 'pr' | 'issue' } | { kind: 'repo'; repo: string };

export type StateFilter = 'all' | 'open' | 'merged' | 'completed' | 'closed';

/**
 * `blocked` is true when the app does not allow the action right now ("Can't …"), and absent when an attempt failed ("Couldn't …").
 * `action` is a fix the banner offers. The banner dismisses itself after running it.
 */
export type Failure = { message: string; blocked?: true; action?: { label: string; onAction: () => void } };

/** A link the browser would not open. `address` is `null` when the link is unknown. Each failure is a new object. */
export type LinkFailure = { address: string | null };

/** The Desktop alerts pages, one per part of the inbox sidebar. */
export type AlertPage = 'priority' | 'viewer' | 'organizations' | 'people';

export type SettingsSection = 'general' | 'data' | 'about' | 'replace-token' | `alerts-${AlertPage}`;

type ViewState = {
  screen: 'inbox' | 'settings';
  settingsSection: SettingsSection;
  nav: NavKey;
  unreadOnly: boolean;
  stateFilter: StateFilter;
  query: string;
  scope: 'view' | 'all';
  /** `selection`, `focusedId`, and `openId` hold list item keys (see `ListItem`). */
  selection: Set<string>;
  focusedId: string | null;
  openId: string | null;
  /** Tree item ids of the expanded sidebar parents: `attention` (Need attention) and `owner:<login>`. */
  expandedNavParents: Set<string>;
  failure: Failure | null;
  linkFailure: LinkFailure | null;
  /** The open thread's unread anchor, captured when it opened and before marking it read. `since` is `null` when the thread had nothing new. Open on GitHub sends it so the page opens at the first new event. */
  dividerSince: { threadId: string; since: string | null } | null;
  /** Shows the Settings page. Without a section it keeps the one last shown. */
  openSettings: (section?: SettingsSection) => void;
  closeSettings: () => void;
  /** Resets `scope` to `'view'` and `stateFilter` to `'all'`, and clears `selection`. The query stays. */
  setNav: (nav: NavKey) => void;
  setUnreadOnly: (unreadOnly: boolean) => void;
  setStateFilter: (stateFilter: StateFilter) => void;
  setQuery: (query: string) => void;
  setScope: (scope: 'view' | 'all') => void;
  setSelection: (selection: Set<string>) => void;
  setFocusedId: (focusedId: string | null) => void;
  setOpenId: (openId: string | null) => void;
  setNavParentExpanded: (id: string, expanded: boolean) => void;
  setFailure: (failure: Failure | null) => void;
  setLinkFailure: (linkFailure: LinkFailure | null) => void;
  setDividerSince: (dividerSince: { threadId: string; since: string | null } | null) => void;
};

export const useViewStore = create<ViewState>()((set) => ({
  screen: 'inbox',
  settingsSection: 'general',
  nav: { kind: 'inbox' },
  unreadOnly: false,
  stateFilter: 'all',
  query: '',
  scope: 'view',
  selection: new Set(),
  focusedId: null,
  openId: null,
  expandedNavParents: new Set(),
  failure: null,
  linkFailure: null,
  dividerSince: null,
  openSettings: (section) => set((state) => ({ screen: 'settings', settingsSection: section ?? state.settingsSection })),
  closeSettings: () => set({ screen: 'inbox' }),
  setNav: (nav) => set({ nav, scope: 'view', stateFilter: 'all', selection: new Set() }),
  setUnreadOnly: (unreadOnly) => set({ unreadOnly }),
  setStateFilter: (stateFilter) => set({ stateFilter }),
  setQuery: (query) => set({ query }),
  setScope: (scope) => set({ scope }),
  setSelection: (selection) => set({ selection }),
  setFocusedId: (focusedId) => set({ focusedId }),
  setOpenId: (openId) => set({ openId }),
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
  setLinkFailure: (linkFailure) => set({ linkFailure }),
  setDividerSince: (dividerSince) => set({ dividerSince }),
}));
