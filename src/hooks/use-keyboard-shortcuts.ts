import { useEffect } from 'react';
import { describeBlockedShortcut, describeNoSubscription } from '../components/feedback/github-errors';
import { readOfflineCause } from './use-offline-cause';
import { announce } from '../components/live-region/announce';
import { unavailableReasonNow } from '../inbox/github-availability';
import { loadHeldItems } from '../inbox/load-held-items';
import { areAllDone, keysOffering, runTriageAction } from '../inbox/run-triage-action';
import { resolveItem } from '../inbox/select-items';
import { copyLink, openLink } from '../ipc/commands';
import { SHORTCUT_ACTIONS, type ShortcutAction } from '../keyboard/shortcut-actions';
import { actionForKey, canFollowG, heldMod, keyForAction, shortcutKey, worksInTextFields } from '../keyboard/shortcut-keys';
import { loadHeldPosts } from '../news/load-held-posts';
import { hasDetails } from '../components/conversation/details-drawer';
import { copyItemLink, openItemsOnGithub } from '../components/conversation/open-on-github';
import { reportLinkCopy } from '../components/notice/notice';
import { FILTER_BUTTON_ID } from '../components/thread-list/filter-menu';
import { SEARCH_FIELD_SELECTOR } from '../components/thread-list/search-box';
import { useNewsStore } from '../store/news-store';
import { useInboxStore, type TriageKind } from '../store/inbox-store';
import { useKeySequenceStore } from '../store/key-sequence-store';
import { usePreferencesStore } from '../store/preferences-store';
import { useSidebarCollapseStore } from '../store/sidebar-collapse-store';
import { useSyncStore } from '../store/sync-store';
import { useViewStore } from '../store/view-store';
import { focusPane } from './focus-pane';
import { isEditableElement } from './is-editable-element';
import { inboxCursor, newsCursor, stepBack, targetId, targetIds, toggleSelected, unlistedPaneId, type ListCursor } from './list-cursor';
import { navigateToListScreen } from './navigate-to-list-screen';
import { changeZoom, isZoomAction } from './use-zoom';

const CONVERSATION_PANE_SELECTOR = '#conversation-pane';
const NEWS_POST_PANE_SELECTOR = '#news-post-pane';
// Dialogs and menus handle their own keys, and a field that records a shortcut takes even the `Mod` chords.
export const OWN_KEYS_SELECTOR = '[role="dialog"], [role="alertdialog"], [role="menu"], [data-records-keys]';

type UseKeyboardShortcutsOptions = {
  /** Receives the element that had focus, which gets focus back when the dialog closes. */
  onShowShortcuts: (returnFocus: HTMLElement | null) => void;
  /** Receives the element that had focus, which gets focus back when Back leaves Settings. */
  onOpenSettings: (returnFocus: HTMLElement | null) => void;
};

/** The screens with a list, where every shortcut works. Settings has none, so only zoom and the actions that go to the inbox or the news work there. */
function hasListShortcuts(): boolean {
  const { screen } = useViewStore.getState();
  return screen === 'inbox' || screen === 'news';
}

/** Cmd+Backspace on macOS, Ctrl+Backspace elsewhere, which clears the command palette's field. */
export function isClearChord(event: KeyboardEvent): boolean {
  return heldMod(event) === true && !event.shiftKey && event.key === 'Backspace';
}

/** Whether the app may take the press where it happened. The places in `OWN_KEYS_SELECTOR` keep every key, and a text field keeps all but those `worksInTextFields` allows. `key` is null for a press that names no shortcut, such as Escape. */
function reachesApp(event: KeyboardEvent, key: string | null): boolean {
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest(OWN_KEYS_SELECTOR) != null) {
    return false;
  }
  if (key !== null) {
    return worksInTextFields(key) || !isEditableElement(target);
  }
  return !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing && !isEditableElement(target);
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

/** The action of a key string under the user's chosen keys. */
function actionFor(key: string): ShortcutAction | undefined {
  return actionForKey(key, usePreferencesStore.getState().shortcutKeys);
}

/** The toggle details key closes the drawer too. The drawer is a dialog, and dialogs keep the app's other shortcuts out. */
function closeDetailsOnKey(key: string | null): boolean {
  const { detailsOpen, closeDetails } = useViewStore.getState();
  if (!detailsOpen || key === null || actionFor(key) !== 'toggleDetails' || !usePreferencesStore.getState().singleKeyShortcuts) {
    return false;
  }
  closeDetails();
  return true;
}

type ActionIn<Group> = { [Action in ShortcutAction]: (typeof SHORTCUT_ACTIONS)[Action]['group'] extends Group ? Action : never }[ShortcutAction];
/** Actions that work wherever focus is. */
type CaptureAction = ActionIn<'navigation' | 'zoom'> | 'copyLink';
/** Actions on list items, which a focused component may take the key from first. */
type ListAction = Exclude<ShortcutAction, CaptureAction>;

function isCaptureAction(action: ShortcutAction): action is CaptureAction {
  return action === 'copyLink' || SHORTCUT_ACTIONS[action].group !== 'thread';
}

/** Returns whether it acted. */
function runTriageKey(kind: TriageKind, cursor: ListCursor, inContent: boolean): boolean {
  const unlisted = unlistedPaneId(cursor, inContent);
  const keys = (kind === 'bookmark' || kind === 'unbookmark') && unlisted !== null ? [unlisted] : targetIds(cursor, inContent);
  if (keys.length === 0) {
    return false;
  }
  // A Done thread has no button for these, so the key does nothing and says nothing.
  if (kind !== 'bookmark' && kind !== 'unbookmark' && areAllDone(keys)) {
    return false;
  }
  // The triage buttons show their reason in a tooltip, so a key press says aloud which action was held back and why, instead of doing nothing.
  if (unavailableReasonNow(kind) !== null) {
    announce(describeBlockedShortcut(kind, useSyncStore.getState().syncStatus?.state === 'offline' ? readOfflineCause() : null));
  } else if ((kind === 'subscribe' || kind === 'unsubscribe') && keysOffering(kind, keys).length === 0) {
    announce(describeNoSubscription(kind));
  } else {
    runTriageAction(kind, keys);
  }
  return true;
}

/** Returns whether it acted. */
function runInboxAction(action: ListAction, inConversation: boolean): boolean {
  const cursor = inboxCursor();
  const unlisted = unlistedPaneId(cursor, inConversation);
  const id = targetId(cursor, inConversation) ?? unlisted;
  switch (action) {
    case 'done':
    case 'read':
    case 'unread':
    case 'bookmark':
    case 'unbookmark':
    case 'subscribe':
    case 'unsubscribe':
      return runTriageKey(action, cursor, inConversation);
    case 'openOnGithub':
      if (id === null) {
        return false;
      }
      openItemsOnGithub(unlisted === null ? targetIds(cursor, inConversation) : [unlisted]);
      return true;
    case 'select': {
      const listed = targetId(cursor, inConversation);
      if (listed === null) {
        return false;
      }
      toggleSelected(cursor, listed);
      return true;
    }
    case 'reminder':
      if (id === null) {
        return false;
      }
      useViewStore.getState().openReminderDialog(id, document.activeElement instanceof HTMLElement ? document.activeElement : null);
      return true;
    case 'toggleDetails':
      // A list row has no Details button, so the key works only where the button is.
      return id !== null && inConversation && openDetails(id);
  }
}

/** The news's actions. Reminders, subscriptions, and details have no counterpart here. Each returns whether it acted. */
const NEWS_ACTIONS: Record<ListAction, ((ids: string[], cursor: ListCursor, inContent: boolean) => boolean) | null> = {
  done: (ids) => {
    void useNewsStore.getState().markDone(ids);
    return true;
  },
  read: (ids) => {
    void useNewsStore.getState().setRead(ids, true);
    return true;
  },
  unread: (ids) => {
    void useNewsStore.getState().setRead(ids, false);
    return true;
  },
  bookmark: (ids) => {
    void useNewsStore.getState().setBookmarked(ids, true);
    return true;
  },
  unbookmark: (ids) => {
    void useNewsStore.getState().setBookmarked(ids, false);
    return true;
  },
  openOnGithub: (ids) => {
    for (const post of useNewsStore.getState().posts.filter((entry) => ids.includes(entry.guid))) {
      void openLink(post.url);
    }
    return true;
  },
  select: (_ids, cursor, inContent) => {
    const id = targetId(cursor, inContent);
    if (id === null) {
      return false;
    }
    toggleSelected(cursor, id);
    return true;
  },
  toggleDetails: null,
  reminder: null,
  subscribe: null,
  unsubscribe: null,
};

/** Returns whether it acted. */
function runNewsAction(action: ListAction, inContent: boolean): boolean {
  const cursor = newsCursor();
  // The open post stays in the pane when removing its bookmark takes it out of the list, so the key that adds it back still reaches it.
  const isBookmarkAction = action === 'bookmark' || action === 'unbookmark';
  const ids = isBookmarkAction && inContent && cursor.openId !== null ? [cursor.openId] : targetIds(cursor, inContent);
  return ids.length > 0 && (NEWS_ACTIONS[action]?.(ids, cursor, inContent) ?? false);
}

/**
 * Runs the action of each shortcut (`src/keyboard/shortcut-actions.ts`) on its default key or the one the user chose. Escape, `g` as the start of a two-key shortcut, and the clear chord are fixed keys. Everything but Escape runs only while the keyboard shortcuts preference is on. The arrow keys and `Enter` belong to the thread list.
 * Settings takes only zoom and the actions that go to the inbox or the news, which leave the page.
 *
 * Navigation actions, zoom, and Copy link run in the capture phase and are stopped there, before any component sees them. Primer's `TreeView` type-ahead would otherwise take them from a focused tree item: it stops every printable key.
 * Escape and the other thread actions run in the bubble phase and skip keys a component already handled, so the tree keeps its letter type-ahead. It also gets the load new key while nothing new is held.
 */
export function useKeyboardShortcuts({ onShowShortcuts, onOpenSettings }: UseKeyboardShortcutsOptions) {
  useEffect(() => {
    // The wait after `g` has no time limit, which a timed reply would need a setting to lift (WCAG 2.2.1). The next key, the pill's close button, or leaving the window ends it.
    const { start: startSequence, cancel: clearSequence } = useKeySequenceStore.getState();
    // The two-key string of a press that completed one, for the listener that runs later.
    const completed = new WeakMap<KeyboardEvent, string>();

    // Each returns whether it acted. A key whose target is absent, such as the search field while no list is shown, passes through.
    const captureActions: Record<CaptureAction, (event: KeyboardEvent) => boolean> = {
      copyLink: copyTargetLink,
      firstPane: () => {
        focusPane('navigation');
        return true;
      },
      secondPane: () => {
        focusPane('list');
        return true;
      },
      thirdPane: () => {
        focusPane('content');
        return true;
      },
      toggleSidebar: () => {
        const { collapsed, toggle } = useSidebarCollapseStore.getState();
        toggle();
        // Focus often stays in another pane, where a screen reader would otherwise say nothing.
        announce(collapsed ? 'Sidebar expanded' : 'Sidebar collapsed');
        return true;
      },
      goToInbox: () => {
        navigateToListScreen('inbox');
        return true;
      },
      goToNews: () => {
        navigateToListScreen('news');
        return true;
      },
      openSettings: () => {
        // Focus can be on the page's body while a dialog is open, which the event's target doesn't show.
        if (document.querySelector(OWN_KEYS_SELECTOR) !== null) {
          return false;
        }
        onOpenSettings(document.activeElement instanceof HTMLElement ? document.activeElement : null);
        return true;
      },
      search: () => clickOrFocus(SEARCH_FIELD_SELECTOR, 'focus'),
      commandPalette: (event) => {
        // As for Settings, the event's target doesn't show every open dialog.
        if (document.querySelector(OWN_KEYS_SELECTOR) !== null) {
          return false;
        }
        if (!event.repeat) {
          useViewStore.getState().openPalette();
        }
        return true;
      },
      filterMenu: () => clickOrFocus(`#${FILTER_BUTTON_ID}`, 'click'),
      loadNew: loadHeld,
      showShortcuts: () => {
        onShowShortcuts(document.activeElement instanceof HTMLElement ? document.activeElement : null);
        return true;
      },
      zoomIn: () => changeZoom('zoomIn'),
      zoomOut: () => changeZoom('zoomOut'),
      resetZoom: () => changeZoom('resetZoom'),
    };

    function runCaptureKey(key: string, event: KeyboardEvent): boolean {
      const action = actionFor(key);
      if (action === undefined || !isCaptureAction(action)) {
        return false;
      }
      if (isZoomAction(action)) {
        // `useZoom` handles these, on more screens than this hook runs on.
        return !worksInTextFields(key) && captureActions[action](event);
      }
      if (!hasListShortcuts() && action !== 'goToInbox' && action !== 'goToNews') {
        return false;
      }
      return captureActions[action](event);
    }

    function stop(event: KeyboardEvent) {
      event.preventDefault();
      event.stopPropagation();
    }

    function handleCaptureKey(event: KeyboardEvent) {
      // Shift is a press of its own, which comes before the second key of `g Shift+N` or `g ?`.
      if (event.key === 'Shift') {
        return;
      }
      const { waitingForSecondKey } = useKeySequenceStore.getState();
      // Every other key ends the wait after `g`.
      clearSequence();
      const key = shortcutKey(event);
      const { singleKeyShortcuts, shortcutKeys } = usePreferencesStore.getState();
      if (!singleKeyShortcuts) {
        return;
      }
      const sequence = waitingForSecondKey && key !== null && canFollowG(key) ? `g ${key}` : null;
      // The details drawer takes no other shortcut, so `g` starts a wait in it only for a details key that begins with it.
      const detailsKey = keyForAction('toggleDetails', shortcutKeys);
      if (useViewStore.getState().detailsOpen && detailsKey?.startsWith('g ')) {
        if (sequence === detailsKey) {
          completed.set(event, sequence);
          return;
        }
        if (waitingForSecondKey && event.key === 'Escape') {
          stop(event);
          return;
        }
        if (key === 'g') {
          startSequence();
          stop(event);
          return;
        }
      }
      if (!reachesApp(event, key)) {
        return;
      }
      // Escape only cancels the sequence, so it doesn't also close the open item or clear the selection.
      if (waitingForSecondKey && event.key === 'Escape') {
        stop(event);
        return;
      }
      if (sequence !== null) {
        const action = actionFor(sequence);
        if (action !== undefined && !isCaptureAction(action)) {
          completed.set(event, sequence);
          return;
        }
        if (runCaptureKey(sequence, event)) {
          stop(event);
          return;
        }
      }
      if (key === 'g') {
        startSequence();
        stop(event);
      } else if (key !== null && runCaptureKey(key, event)) {
        stop(event);
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      const key = completed.get(event) ?? shortcutKey(event);
      if (!event.defaultPrevented && closeDetailsOnKey(key)) {
        event.preventDefault();
        return;
      }
      if (event.defaultPrevented || !hasListShortcuts() || !reachesApp(event, key)) {
        return;
      }
      const onNews = useViewStore.getState().screen === 'news';
      // The inbox stays mounted behind the news screen, so its keys must not reach the inbox's hidden selection or open thread.
      const inContent = event.target instanceof Element && event.target.closest(onNews ? NEWS_POST_PANE_SELECTOR : CONVERSATION_PANE_SELECTOR) !== null;
      if (event.key === 'Escape') {
        if (stepBack(onNews ? newsCursor() : inboxCursor(), inContent)) {
          event.preventDefault();
        }
        return;
      }
      const action = key === null ? undefined : actionFor(key);
      if (action === undefined || isCaptureAction(action) || !usePreferencesStore.getState().singleKeyShortcuts) {
        return;
      }
      if (onNews ? runNewsAction(action, inContent) : runInboxAction(action, inContent)) {
        event.preventDefault();
      }
    }
    document.addEventListener('keydown', handleCaptureKey, { capture: true });
    // On `window`, so an open Primer tooltip, which listens on `document`, takes Escape first whichever listener was added first.
    window.addEventListener('keydown', handleKeyDown);
    // After a trip to another window, the user's next key is meant on its own, not as the end of `g`.
    window.addEventListener('blur', clearSequence);
    return () => {
      clearSequence();
      document.removeEventListener('keydown', handleCaptureKey, { capture: true });
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('blur', clearSequence);
    };
  }, [onShowShortcuts, onOpenSettings]);
}
