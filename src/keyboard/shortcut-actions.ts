type ShortcutActionInfo = {
  label: string;
  group: 'thread' | 'navigation' | 'zoom';
  /** In the format Primer's `KeybindingHint` takes. `Mod` is Cmd on macOS, Ctrl elsewhere. */
  defaultKey: string;
};

/** Every action a key can run, in the order to list them. */
export const SHORTCUT_ACTIONS = {
  done: { label: 'Mark as done', group: 'thread', defaultKey: 'e' },
  read: { label: 'Mark as read', group: 'thread', defaultKey: 'r' },
  unread: { label: 'Mark as unread', group: 'thread', defaultKey: 'Shift+R' },
  toggleDetails: { label: "Show or hide the open thread's details", group: 'thread', defaultKey: 'd' },
  openOnGithub: { label: 'Open on GitHub', group: 'thread', defaultKey: 'o' },
  reminder: { label: 'Set or change reminder', group: 'thread', defaultKey: 'h' },
  bookmark: { label: 'Bookmark', group: 'thread', defaultKey: 'b' },
  unbookmark: { label: 'Remove bookmark', group: 'thread', defaultKey: 'Shift+B' },
  unsubscribe: { label: 'Unsubscribe', group: 'thread', defaultKey: 'm' },
  subscribe: { label: 'Subscribe', group: 'thread', defaultKey: 'Shift+M' },
  copyLink: { label: 'Copy link', group: 'thread', defaultKey: 'Mod+Shift+C' },
  select: { label: 'Select or deselect the focused thread', group: 'thread', defaultKey: 'x' },
  firstPane: { label: 'Go to first pane', group: 'navigation', defaultKey: 'Mod+1' },
  secondPane: { label: 'Go to second pane', group: 'navigation', defaultKey: 'Mod+2' },
  thirdPane: { label: 'Go to third pane', group: 'navigation', defaultKey: 'Mod+3' },
  toggleSidebar: { label: 'Collapse or expand the sidebar', group: 'navigation', defaultKey: 'Mod+Shift+S' },
  goToInbox: { label: 'Go to Inbox', group: 'navigation', defaultKey: 'g n' },
  goToNews: { label: 'Go to GitHub news', group: 'navigation', defaultKey: 'g b' },
  openSettings: { label: 'Go to Settings', group: 'navigation', defaultKey: 'Mod+,' },
  search: { label: 'Go to search', group: 'navigation', defaultKey: '/' },
  commandPalette: { label: 'Open the command palette', group: 'navigation', defaultKey: 'Mod+K' },
  filterMenu: { label: 'Open the filter menu', group: 'navigation', defaultKey: 'Shift+S' },
  loadNew: { label: 'Load new notifications or posts', group: 'navigation', defaultKey: 'n' },
  showShortcuts: { label: 'Show keyboard shortcuts', group: 'navigation', defaultKey: '?' },
  zoomIn: { label: 'Zoom in', group: 'zoom', defaultKey: 'Mod+Plus' },
  zoomOut: { label: 'Zoom out', group: 'zoom', defaultKey: 'Mod+-' },
  resetZoom: { label: 'Reset zoom', group: 'zoom', defaultKey: 'Mod+0' },
} as const satisfies Record<string, ShortcutActionInfo>;

export type ShortcutAction = keyof typeof SHORTCUT_ACTIONS;
