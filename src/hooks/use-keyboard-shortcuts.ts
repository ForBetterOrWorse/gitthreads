import { platform } from '@tauri-apps/plugin-os';
import { useEffect } from 'react';
import { describeBlockedShortcut } from '../components/feedback/github-errors';
import { selectPosts } from '../changelog/select-posts';
import { announce } from '../components/live-region/announce';
import { unavailableReasonNow } from '../inbox/github-availability';
import { loadHeldItems } from '../inbox/load-held-items';
import { currentItems, runTriageAction } from '../inbox/run-triage-action';
import type { ListItem } from '../inbox/select-items';
import { openLink } from '../ipc/commands';
import type { ChangelogPost } from '../ipc/bindings/ChangelogPost';
import { openItemsOnGithub } from '../components/conversation/open-on-github';
import { FILTER_BUTTON_ID } from '../components/thread-list/filter-menu';
import { SEARCH_FIELD_SELECTOR } from '../components/thread-list/search-box';
import { useChangelogStore } from '../store/changelog-store';
import { useInboxStore, type TriageKind } from '../store/inbox-store';
import { useKeySequenceStore } from '../store/key-sequence-store';
import { usePreferencesStore } from '../store/preferences-store';
import { useSyncStore } from '../store/sync-store';
import { useViewStore } from '../store/view-store';
import { focusPane, type Pane } from './focus-pane';
import { isEditableElement } from './is-editable-element';
import { navigateToListScreen, type ListScreen } from './navigate-to-list-screen';

const CONVERSATION_PANE_SELECTOR = '#conversation-pane';
const CHANGELOG_POST_PANE_SELECTOR = '#changelog-post-pane';
// Dialogs and menus handle their own keys.
const OWN_KEYS_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="menu"]';

type UseKeyboardShortcutsOptions = {
  /** Receives the element that had focus, which gets focus back when the dialog closes. */
  onShowShortcuts: (returnFocus: HTMLElement | null) => void;
};

const PANE_KEYS: Record<string, Pane> = { '1': 'navigation', '2': 'list', '3': 'content' };
// `g n` matches GitHub's own shortcut for notifications. `b` is for the GitHub blog, which includes the changelog.
const SCREEN_KEYS: Record<string, ListScreen> = { n: 'inbox', b: 'changelog' };

/** The screens with a list these shortcuts work on. Settings has none. */
function hasListShortcuts(): boolean {
  const { screen } = useViewStore.getState();
  return screen === 'inbox' || screen === 'changelog';
}

/**
 * Cmd+1 to Cmd+3 on macOS, Ctrl elsewhere. A modifier cannot be typed as text, so the keys also work from the search field.
 * Only dialogs and menus, which handle their own keys, keep them.
 */
function paneForEvent(event: KeyboardEvent): Pane | null {
  const isMac = platform() === 'macos';
  const primary = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!primary || event.altKey || event.shiftKey || event.isComposing || !hasListShortcuts()) {
    return null;
  }
  const target = event.target instanceof Element ? event.target : null;
  return target?.closest(OWN_KEYS_SELECTOR) == null ? (PANE_KEYS[event.key] ?? null) : null;
}

/** Names a key the way the global key table does: Shift+S for the filter menu, whatever Caps Lock does to the letter, and the plain key otherwise. */
function globalKeyName(event: KeyboardEvent): string {
  return event.shiftKey && event.key.toLowerCase() === 's' ? 'Shift+S' : event.key;
}

/** Focuses or clicks the element the selector finds. Returns false when it is absent, such as while no list is shown. */
function clickOrFocus(selector: string, action: 'click' | 'focus'): boolean {
  const element = document.querySelector<HTMLElement>(selector);
  element?.[action]();
  return element !== null;
}

const TRIAGE_KEYS: ReadonlySet<string> = new Set(['e', 'r', 'b', 'm']);

function isShortcutEvent(event: KeyboardEvent): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing || !hasListShortcuts()) {
    return false;
  }
  const target = event.target instanceof Element ? event.target : null;
  return !isEditableElement(target) && target?.closest(OWN_KEYS_SELECTOR) == null;
}

/**
 * The item a key acts on. While focus is in the conversation pane, that is the open thread, which the pane's header buttons act on.
 * Elsewhere it is the highlighted row, else the open thread.
 */
function targetItem(inConversation: boolean): ListItem | null {
  const { focusedId, openId } = useViewStore.getState();
  const key = inConversation ? openId : (focusedId ?? openId);
  return currentItems().find((item) => item.key === key) ?? null;
}

/** The keys of the selected items in list order, or the target item's key when nothing is selected. In the conversation pane, only the open thread's key. */
function triageTargetKeys(inConversation: boolean): string[] {
  if (inConversation) {
    const item = targetItem(true);
    return item === null ? [] : [item.key];
  }
  const { selection } = useViewStore.getState();
  const selected = currentItems()
    .filter((item) => selection.has(item.key))
    .map((item) => item.key);
  if (selected.length > 0) {
    return selected;
  }
  const item = targetItem(false);
  return item === null ? [] : [item.key];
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

function toggleSelection(item: ListItem) {
  const view = useViewStore.getState();
  const next = new Set(view.selection);
  if (!next.delete(item.key)) {
    next.add(item.key);
  }
  view.setSelection(next);
  const count = currentItems().filter((entry) => next.has(entry.key)).length;
  announce(count === 0 ? 'Selection cleared' : `${count} selected`);
}

function handleEscape(): boolean {
  const view = useViewStore.getState();
  if (view.selection.size > 0) {
    view.setSelection(new Set());
    announce('Selection cleared');
    return true;
  }
  return false;
}

/** The visible posts, in list order. */
function currentPosts(): ChangelogPost[] {
  return selectPosts(useChangelogStore.getState().posts, useViewStore.getState().changelog);
}

/** The posts a changelog key acts on: the selection, else the highlighted row, else the open post. In the content pane, only the open post. */
function changelogTargets(inContent: boolean): ChangelogPost[] {
  const { selection, focusedId, openId } = useViewStore.getState().changelog;
  const posts = currentPosts();
  if (inContent) {
    return posts.filter((post) => post.guid === openId);
  }
  const selected = posts.filter((post) => selection.has(post.guid));
  if (selected.length > 0) {
    return selected;
  }
  return posts.filter((post) => post.guid === (focusedId ?? openId));
}

function toggleChangelogSelection(post: ChangelogPost) {
  const view = useViewStore.getState();
  const next = new Set(view.changelog.selection);
  if (!next.delete(post.guid)) {
    next.add(post.guid);
  }
  view.setChangelogSelection(next);
  const count = currentPosts().filter((entry) => next.has(entry.guid)).length;
  announce(count === 0 ? 'Selection cleared' : `${count} selected`);
}

/** The changelog's single keys. Bookmark, mute, and new-items keys have no counterpart here, so they are absent. Each returns whether it acted. */
const CHANGELOG_KEYS: Record<string, (targets: ChangelogPost[], shiftKey: boolean, inContent: boolean) => boolean> = {
  e: (targets) => {
    void useChangelogStore.getState().markDone(targets.map((post) => post.guid));
    return true;
  },
  r: (targets, shiftKey) => {
    void useChangelogStore.getState().setRead(
      targets.map((post) => post.guid),
      !shiftKey
    );
    return true;
  },
  o: (targets) => {
    for (const post of targets) {
      void openLink(post.url);
    }
    return true;
  },
  x: (_targets, _shiftKey, inContent) => {
    const post = changelogTargetRow(inContent);
    if (post === null) {
      return false;
    }
    toggleChangelogSelection(post);
    return true;
  },
};

/** The one post `x` toggles: the highlighted row, else the open post. */
function changelogTargetRow(inContent: boolean): ChangelogPost | null {
  const { focusedId, openId } = useViewStore.getState().changelog;
  const key = inContent ? openId : (focusedId ?? openId);
  return currentPosts().find((post) => post.guid === key) ?? null;
}

function handleChangelogKey(event: KeyboardEvent, inContent: boolean) {
  const key = event.key.toLowerCase();
  if (key === 'escape') {
    const view = useViewStore.getState();
    if (view.changelog.selection.size > 0) {
      view.setChangelogSelection(new Set());
      announce('Selection cleared');
      event.preventDefault();
    }
    return;
  }
  const targets = changelogTargets(inContent);
  if (targets.length > 0 && CHANGELOG_KEYS[key]?.(targets, event.shiftKey, inContent)) {
    event.preventDefault();
  }
}

/**
 * Escape, the pane keys, the screen-navigation sequence, and the single-key triage, search, filter, and help shortcuts. Everything but Escape runs only while the keyboard shortcuts preference is on. The arrow keys and `Enter` belong to the thread list.
 *
 * The pane keys, the screen-navigation sequence, and the single keys that work from anywhere (`/`, Shift+S, `?`) are handled in the capture phase and stopped there, before any component sees them. Primer's `TreeView` type-ahead would otherwise take them from a focused tree item: it stops every printable key.
 * Escape and the keys that act on list items run in the bubble phase and skip keys a component already handled, so the tree keeps its letter type-ahead.
 */
export function useKeyboardShortcuts({ onShowShortcuts }: UseKeyboardShortcutsOptions) {
  useEffect(() => {
    // The wait after `g` has no time limit, which a timed reply would need a setting to lift (WCAG 2.2.1). The next key, the pill's close button, or leaving the window ends it.
    const { start: startScreenSequence, cancel: clearScreenSequence } = useKeySequenceStore.getState();

    // Each returns whether it acted. A key whose target is absent, such as the search field while no list is shown, passes through.
    const globalKeys: Record<string, () => boolean> = {
      '/': () => clickOrFocus(SEARCH_FIELD_SELECTOR, 'focus'),
      'Shift+S': () => clickOrFocus(`#${FILTER_BUTTON_ID}`, 'click'),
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
      } else if (!isShortcutEvent(event)) {
        clearScreenSequence();
        return;
      } else {
        if (useKeySequenceStore.getState().waitingForScreenKey) {
          clearScreenSequence();
          const screen = SCREEN_KEYS[event.key.toLowerCase()];
          // Escape only cancels the sequence, so it doesn't also clear the selection.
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
        } else if (!globalKeys[globalKeyName(event)]?.()) {
          return;
        }
      }
      event.preventDefault();
      event.stopPropagation();
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || !isShortcutEvent(event)) {
        return;
      }
      if (useViewStore.getState().screen === 'changelog') {
        // The inbox stays mounted behind this screen, so its keys must not reach the inbox's hidden selection or open thread.
        if (event.key === 'Escape' || usePreferencesStore.getState().singleKeyShortcuts) {
          handleChangelogKey(event, event.target instanceof Element && event.target.closest(CHANGELOG_POST_PANE_SELECTOR) !== null);
        }
        return;
      }
      if (event.key === 'Escape') {
        if (handleEscape()) {
          event.preventDefault();
        }
        return;
      }
      if (!usePreferencesStore.getState().singleKeyShortcuts) {
        return;
      }
      const inConversation = event.target instanceof Element && event.target.closest(CONVERSATION_PANE_SELECTOR) !== null;
      // Caps Lock turns a plain `r` into `'R'`, so the letter picks the action and Shift alone picks the direction.
      const key = event.key.toLowerCase();
      if (TRIAGE_KEYS.has(key)) {
        const keys = triageTargetKeys(inConversation);
        if (keys.length === 0) {
          return;
        }
        // The triage buttons show their reason in a tooltip, so a key press says aloud which action was held back and why, instead of doing nothing.
        const kind = triageKind(key, event.shiftKey);
        if (unavailableReasonNow(kind) !== null) {
          announce(describeBlockedShortcut(kind, useSyncStore.getState().syncStatus?.state === 'offline'));
        } else {
          runTriageAction(kind, keys);
        }
        event.preventDefault();
        return;
      }
      if (key === 'n') {
        if (useInboxStore.getState().newItemCount() > 0) {
          loadHeldItems();
          event.preventDefault();
        }
        return;
      }
      const item = targetItem(inConversation);
      if (item === null) {
        return;
      }
      switch (key) {
        case 'o':
          openItemsOnGithub(triageTargetKeys(inConversation));
          break;
        case 'x':
          toggleSelection(item);
          break;
        default:
          return;
      }
      event.preventDefault();
    }
    document.addEventListener('keydown', handleGlobalKey, { capture: true });
    document.addEventListener('keydown', handleKeyDown);
    // After a trip to another window, the user's next key is meant on its own, not as the end of `g`.
    window.addEventListener('blur', clearScreenSequence);
    return () => {
      clearScreenSequence();
      document.removeEventListener('keydown', handleGlobalKey, { capture: true });
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', clearScreenSequence);
    };
  }, [onShowShortcuts]);
}
