import { platform } from '@tauri-apps/plugin-os';
import { useEffect } from 'react';
import { describeBlockedShortcut, describeNoSubscription } from '../components/feedback/github-errors';
import { readOfflineCause } from './use-offline-cause';
import { announce } from '../components/live-region/announce';
import { unavailableReasonNow } from '../inbox/github-availability';
import { loadHeldItems } from '../inbox/load-held-items';
import { areAllDone, keysOffering, runTriageAction } from '../inbox/run-triage-action';
import { resolveItem } from '../inbox/select-items';
import { copyLink, openLink } from '../ipc/commands';
import { loadHeldPosts } from '../news/load-held-posts';
import { hasDetails } from '../components/conversation/details-drawer';
import { copyItemLink, openItemsOnGithub } from '../components/conversation/open-on-github';
import { reportLinkCopy } from '../components/copy-notice/copy-notice';
import { FILTER_BUTTON_ID } from '../components/thread-list/filter-menu';
import { SEARCH_FIELD_SELECTOR } from '../components/thread-list/search-box';
import { useNewsStore } from '../store/news-store';
import { useInboxStore, type TriageKind } from '../store/inbox-store';
import { useKeySequenceStore } from '../store/key-sequence-store';
import { usePreferencesStore } from '../store/preferences-store';
import { useSidebarCollapseStore } from '../store/sidebar-collapse-store';
import { useSyncStore } from '../store/sync-store';
import { useViewStore } from '../store/view-store';
import { focusPane, type Pane } from './focus-pane';
import { isEditableElement } from './is-editable-element';
import { inboxCursor, newsCursor, stepBack, targetId, targetIds, toggleSelected, unlistedPaneId, type ListCursor } from './list-cursor';
import { navigateToListScreen, type ListScreen } from './navigate-to-list-screen';

const CONVERSATION_PANE_SELECTOR = '#conversation-pane';
const NEWS_POST_PANE_SELECTOR = '#news-post-pane';
// Dialogs and menus handle their own keys.
export const OWN_KEYS_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="menu"]';

type UseKeyboardShortcutsOptions = {
  /** Receives the element that had focus, which gets focus back when the dialog closes. */
  onShowShortcuts: (returnFocus: HTMLElement | null) => void;
  /** Receives the element that had focus, which gets focus back when Back leaves Settings. */
  onOpenSettings: (returnFocus: HTMLElement | null) => void;
};

const PANE_KEYS: Record<string, Pane> = { '1': 'navigation', '2': 'list', '3': 'content' };
// `g n` matches GitHub's own shortcut for notifications. `b` is for the GitHub blog, which includes the news.
const SCREEN_KEYS: Record<string, ListScreen> = { n: 'inbox', b: 'news' };

/** The screens with a list, where every shortcut works. Settings has none, so only the screen-navigation sequence works there. */
function hasListShortcuts(): boolean {
  const { screen } = useViewStore.getState();
  return screen === 'inbox' || screen === 'news';
}

/** Whether the key is held with Cmd on macOS, or Ctrl elsewhere, with Shift as given and nothing else. */
function isPrimaryChord(event: KeyboardEvent, shiftKey: boolean): boolean {
  const isMac = platform() === 'macos';
  const primary = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  return primary && !event.altKey && event.shiftKey === shiftKey && !event.isComposing;
}

/** Cmd+K on macOS, Ctrl+K elsewhere, which opens the command palette and closes it. */
export function isPaletteChord(event: KeyboardEvent): boolean {
  return isPrimaryChord(event, false) && event.key.toLowerCase() === 'k';
}

/** Cmd+Backspace on macOS, Ctrl+Backspace elsewhere, which clears the command palette's field. */
export function isClearChord(event: KeyboardEvent): boolean {
  return isPrimaryChord(event, false) && event.key === 'Backspace';
}

/**
 * Whether a chord with Cmd on macOS, or Ctrl elsewhere, is one of the app's. A modifier cannot be typed as text, so the chords also work from the search field.
 * Only dialogs and menus, which handle their own keys, keep them.
 */
function isAppChord(event: KeyboardEvent, shiftKey: boolean): boolean {
  if (!isPrimaryChord(event, shiftKey) || !hasListShortcuts()) {
    return false;
  }
  const target = event.target instanceof Element ? event.target : null;
  return target?.closest(OWN_KEYS_SELECTOR) == null;
}

/** Cmd+1 to Cmd+3 on macOS, Ctrl elsewhere. */
function paneForEvent(event: KeyboardEvent): Pane | null {
  return isAppChord(event, false) ? (PANE_KEYS[event.key] ?? null) : null;
}

/** Cmd+Shift+C on macOS, Ctrl+Shift+C elsewhere. */
function isCopyLinkChord(event: KeyboardEvent): boolean {
  return isAppChord(event, true) && event.key.toLowerCase() === 'c';
}

/** Cmd+Shift+S on macOS, Ctrl+Shift+S elsewhere. */
function isCollapseSidebarChord(event: KeyboardEvent): boolean {
  return isAppChord(event, true) && event.key.toLowerCase() === 's';
}

/** Cmd+, on macOS, Ctrl+, elsewhere: the usual desktop key for an app's settings. */
function isSettingsChord(event: KeyboardEvent): boolean {
  return isAppChord(event, false) && event.key === ',';
}

/** Copies the link Open on GitHub opens for the item the item keys act on. Returns false when there is none. */
function copyTargetLink(event: KeyboardEvent): boolean {
  const target = event.target instanceof Element ? event.target : null;
  if (useViewStore.getState().screen === 'news') {
    const id = targetId(newsCursor(), target?.closest(NEWS_POST_PANE_SELECTOR) != null);
    const post = useNewsStore.getState().posts.find((entry) => entry.guid === id);
    if (post === undefined) {
      return false;
    }
    reportLinkCopy(copyLink(post.url));
    return true;
  }
  const cursor = inboxCursor();
  const inPane = target?.closest(CONVERSATION_PANE_SELECTOR) != null;
  const id = targetId(cursor, inPane) ?? unlistedPaneId(cursor, inPane);
  if (id === null) {
    return false;
  }
  copyItemLink(id);
  return true;
}

/** Names a key the way the global key table does, whatever Caps Lock does to a letter: Shift+S for the filter menu, and the plain key otherwise. */
function globalKeyName(event: KeyboardEvent): string {
  const key = event.key.toLowerCase();
  return event.shiftKey && key === 's' ? 'Shift+S' : key;
}

/** Loads what the sidebar footer's button offers on the screen in view. Returns false when nothing new is held. */
function loadHeld(): boolean {
  if (useViewStore.getState().screen === 'news') {
    if (useNewsStore.getState().newPostGuids().length === 0) {
      return false;
    }
    loadHeldPosts();
    return true;
  }
  if (useInboxStore.getState().newItemCount() === 0) {
    return false;
  }
  loadHeldItems();
  return true;
}

/** Focuses or clicks the element the selector finds. Returns false when it is absent, such as while no list is shown. */
function clickOrFocus(selector: string, action: 'click' | 'focus'): boolean {
  const element = document.querySelector<HTMLElement>(selector);
  element?.[action]();
  return element !== null;
}

/** Shows the details of the open thread. Returns false when it has none. */
function openDetails(id: string): boolean {
  const thread = resolveItem(useInboxStore.getState().lookupThreads(), id)?.thread;
  if (thread === undefined || !hasDetails(thread)) {
    return false;
  }
  useViewStore.getState().openDetails(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  return true;
}

/** `d` closes the details drawer too. The drawer is a dialog, and dialogs keep the app's other shortcuts out. */
function closeDetailsOnKey(event: KeyboardEvent): boolean {
  const { detailsOpen, closeDetails } = useViewStore.getState();
  const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
  if (!detailsOpen || !plain || event.key.toLowerCase() !== 'd' || !usePreferencesStore.getState().singleKeyShortcuts) {
    return false;
  }
  closeDetails();
  return true;
}

const TRIAGE_KEYS: ReadonlySet<string> = new Set(['e', 'r', 'b', 'm']);

function isShortcutEvent(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing) {
    return false;
  }
  const target = event.target instanceof Element ? event.target : null;
  return !isEditableElement(target) && target?.closest(OWN_KEYS_SELECTOR) == null;
}

function triageKind(key: string, shiftKey: boolean): TriageKind {
  switch (key) {
    case 'e':
      return 'done';
    case 'r':
      return shiftKey ? 'unread' : 'read';
    case 'b':
      return shiftKey ? 'unbookmark' : 'bookmark';
    case 'm':
      return shiftKey ? 'subscribe' : 'unsubscribe';
    default:
      throw new Error(`Not a triage key: ${key}`);
  }
}

/** The news's single keys. Reminder and subscription keys have no counterpart here, so they are absent. Each returns whether it acted. */
const NEWS_KEYS: Record<string, (ids: string[], shiftKey: boolean, cursor: ListCursor, inContent: boolean) => boolean> = {
  e: (ids) => {
    void useNewsStore.getState().markDone(ids);
    return true;
  },
  r: (ids, shiftKey) => {
    void useNewsStore.getState().setRead(ids, !shiftKey);
    return true;
  },
  b: (ids, shiftKey) => {
    void useNewsStore.getState().setBookmarked(ids, !shiftKey);
    return true;
  },
  o: (ids) => {
    for (const post of useNewsStore.getState().posts.filter((entry) => ids.includes(entry.guid))) {
      void openLink(post.url);
    }
    return true;
  },
  x: (_ids, _shiftKey, cursor, inContent) => {
    const id = targetId(cursor, inContent);
    if (id === null) {
      return false;
    }
    toggleSelected(cursor, id);
    return true;
  },
};

function handleNewsKey(event: KeyboardEvent, inContent: boolean) {
  const key = event.key.toLowerCase();
  const cursor = newsCursor();
  if (key === 'escape') {
    if (stepBack(cursor, inContent)) {
      event.preventDefault();
    }
    return;
  }
  // The open post stays in the pane when removing its bookmark takes it out of the list, so the key that adds it back still reaches it.
  const ids = key === 'b' && inContent && cursor.openId !== null ? [cursor.openId] : targetIds(cursor, inContent);
  if (ids.length > 0 && NEWS_KEYS[key]?.(ids, event.shiftKey, cursor, inContent)) {
    event.preventDefault();
  }
}

/**
 * Escape, the pane keys, the command palette, Open Settings, Copy link, Collapse sidebar, the screen-navigation sequence, and the single-key triage, search, filter, and help shortcuts. Everything but Escape runs only while the keyboard shortcuts preference is on. The arrow keys and `Enter` belong to the thread list.
 * Settings takes only the screen-navigation sequence, which leaves the page for the screen it picks.
 *
 * The pane keys, the command palette, Open Settings, Copy link, Collapse sidebar, the screen-navigation sequence, and the single keys that work from anywhere (`/`, Shift+S, `n`, `?`) are handled in the capture phase and stopped there, before any component sees them. Primer's `TreeView` type-ahead would otherwise take them from a focused tree item: it stops every printable key.
 * Escape and the keys that act on list items run in the bubble phase and skip keys a component already handled, so the tree keeps its letter type-ahead. It also gets `n` while nothing new is held.
 */
export function useKeyboardShortcuts({ onShowShortcuts, onOpenSettings }: UseKeyboardShortcutsOptions) {
  useEffect(() => {
    // The wait after `g` has no time limit, which a timed reply would need a setting to lift (WCAG 2.2.1). The next key, the pill's close button, or leaving the window ends it.
    const { start: startScreenSequence, cancel: clearScreenSequence } = useKeySequenceStore.getState();

    // Each returns whether it acted. A key whose target is absent, such as the search field while no list is shown, passes through.
    const globalKeys: Record<string, () => boolean> = {
      '/': () => clickOrFocus(SEARCH_FIELD_SELECTOR, 'focus'),
      'Shift+S': () => clickOrFocus(`#${FILTER_BUTTON_ID}`, 'click'),
      n: loadHeld,
      '?': () => {
        onShowShortcuts(document.activeElement instanceof HTMLElement ? document.activeElement : null);
        return true;
      },
    };

    function handleGlobalKey(event: KeyboardEvent) {
      if (!usePreferencesStore.getState().singleKeyShortcuts) {
        clearScreenSequence();
        return;
      }
      const pane = paneForEvent(event);
      if (pane !== null) {
        clearScreenSequence();
        focusPane(pane);
      } else if (isPaletteChord(event) && isAppChord(event, false)) {
        clearScreenSequence();
        // Focus can be on the page's body while a dialog is open, which the event's target doesn't show.
        if (document.querySelector(OWN_KEYS_SELECTOR) !== null) {
          return;
        }
        if (!event.repeat) {
          useViewStore.getState().openPalette();
        }
      } else if (isSettingsChord(event)) {
        clearScreenSequence();
        // Focus can be on the page's body while a dialog is open, which the event's target doesn't show.
        if (document.querySelector(OWN_KEYS_SELECTOR) !== null) {
          return;
        }
        onOpenSettings(document.activeElement instanceof HTMLElement ? document.activeElement : null);
      } else if (isCollapseSidebarChord(event)) {
        clearScreenSequence();
        const { collapsed, toggle } = useSidebarCollapseStore.getState();
        toggle();
        // Focus often stays in another pane, where a screen reader would otherwise say nothing.
        announce(collapsed ? 'Sidebar expanded' : 'Sidebar collapsed');
      } else if (isCopyLinkChord(event)) {
        clearScreenSequence();
        if (!copyTargetLink(event)) {
          return;
        }
      } else if (!isShortcutEvent(event)) {
        clearScreenSequence();
        return;
      } else {
        if (useKeySequenceStore.getState().waitingForScreenKey) {
          clearScreenSequence();
          const screen = SCREEN_KEYS[event.key.toLowerCase()];
          // Escape only cancels the sequence, so it doesn't also close the open item or clear the selection.
          if (screen !== undefined || event.key === 'Escape') {
            if (screen !== undefined) {
              navigateToListScreen(screen);
            }
            event.preventDefault();
            event.stopPropagation();
            return;
          }
        }
        if (event.key.toLowerCase() === 'g') {
          startScreenSequence();
        } else if (!hasListShortcuts() || !globalKeys[globalKeyName(event)]?.()) {
          return;
        }
      }
      event.preventDefault();
      event.stopPropagation();
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (!event.defaultPrevented && closeDetailsOnKey(event)) {
        event.preventDefault();
        return;
      }
      if (event.defaultPrevented || !hasListShortcuts() || !isShortcutEvent(event)) {
        return;
      }
      if (useViewStore.getState().screen === 'news') {
        // The inbox stays mounted behind this screen, so its keys must not reach the inbox's hidden selection or open thread.
        if (event.key === 'Escape' || usePreferencesStore.getState().singleKeyShortcuts) {
          handleNewsKey(event, event.target instanceof Element && event.target.closest(NEWS_POST_PANE_SELECTOR) !== null);
        }
        return;
      }
      const inConversation = event.target instanceof Element && event.target.closest(CONVERSATION_PANE_SELECTOR) !== null;
      if (event.key === 'Escape') {
        if (stepBack(inboxCursor(), inConversation)) {
          event.preventDefault();
        }
        return;
      }
      if (!usePreferencesStore.getState().singleKeyShortcuts) {
        return;
      }
      // Caps Lock turns a plain `r` into `'R'`, so the letter picks the action and Shift alone picks the direction.
      const key = event.key.toLowerCase();
      const cursor = inboxCursor();
      const unlisted = unlistedPaneId(cursor, inConversation);
      if (TRIAGE_KEYS.has(key)) {
        const keys = key === 'b' && unlisted !== null ? [unlisted] : targetIds(cursor, inConversation);
        if (keys.length === 0) {
          return;
        }
        // The triage buttons show their reason in a tooltip, so a key press says aloud which action was held back and why, instead of doing nothing.
        const kind = triageKind(key, event.shiftKey);
        // A Done thread has no button for these, so the key does nothing and says nothing.
        if (kind !== 'bookmark' && kind !== 'unbookmark' && areAllDone(keys)) {
          return;
        }
        if (unavailableReasonNow(kind) !== null) {
          announce(describeBlockedShortcut(kind, useSyncStore.getState().syncStatus?.state === 'offline' ? readOfflineCause() : null));
        } else if ((kind === 'subscribe' || kind === 'unsubscribe') && keysOffering(kind, keys).length === 0) {
          announce(describeNoSubscription(kind));
        } else {
          runTriageAction(kind, keys);
        }
        event.preventDefault();
        return;
      }
      const id = targetId(cursor, inConversation) ?? (key === 'x' ? null : unlisted);
      if (id === null) {
        return;
      }
      switch (key) {
        case 'o':
          openItemsOnGithub(unlisted === null ? targetIds(cursor, inConversation) : [unlisted]);
          break;
        case 'x':
          toggleSelected(cursor, id);
          break;
        case 'h':
          useViewStore.getState().openReminderDialog(id, document.activeElement instanceof HTMLElement ? document.activeElement : null);
          break;
        case 'd':
          // A list row has no Details button, so the key works only where the button is.
          if (event.shiftKey || !inConversation || !openDetails(id)) {
            return;
          }
          break;
        default:
          return;
      }
      event.preventDefault();
    }
    document.addEventListener('keydown', handleGlobalKey, { capture: true });
    // On `window`, so an open Primer tooltip, which listens on `document`, takes Escape first whichever listener was added first.
    window.addEventListener('keydown', handleKeyDown);
    // After a trip to another window, the user's next key is meant on its own, not as the end of `g`.
    window.addEventListener('blur', clearScreenSequence);
    return () => {
      clearScreenSequence();
      document.removeEventListener('keydown', handleGlobalKey, { capture: true });
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', clearScreenSequence);
    };
  }, [onShowShortcuts, onOpenSettings]);
}
