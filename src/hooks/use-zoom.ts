import { useEffect } from 'react';
import { showToast } from '../components/toast/toast-store';
import { setZoom } from '../ipc/commands';
import type { ShortcutAction } from '../keyboard/shortcut-actions';
import { actionForKey, shortcutKey, worksInTextFields } from '../keyboard/shortcut-keys';
import { DEFAULT_ZOOM, usePreferencesStore, ZOOM_LEVELS, type ZoomLevel } from '../store/preferences-store';

type ZoomAction = 'zoomIn' | 'zoomOut' | 'resetZoom';

export function isZoomAction(action: ShortcutAction): action is ZoomAction {
  return action === 'zoomIn' || action === 'zoomOut' || action === 'resetZoom';
}

/** The first and last levels stay where they are. */
function nextLevel(zoom: ZoomLevel, action: ZoomAction): ZoomLevel {
  if (action === 'resetZoom') {
    return DEFAULT_ZOOM;
  }
  const index = ZOOM_LEVELS.indexOf(zoom) + (action === 'zoomIn' ? 1 : -1);
  return ZOOM_LEVELS[index] ?? zoom;
}

/** Changes the zoom for a shortcut and shows the new level. Returns true, because it always acts. */
export function changeZoom(action: ZoomAction): boolean {
  const { zoom, setZoom: saveZoom } = usePreferencesStore.getState();
  const next = nextLevel(zoom, action);
  saveZoom(next);
  showToast(`Zoom ${next}%`, 'info');
  return true;
}

/**
 * Applies the zoom preference, and runs the zoom shortcuts whose key has `Mod`. Those work on every screen, sign-in included, and in dialogs and menus, where they can't be mistaken for typing.
 * `useKeyboardShortcuts` runs the zoom shortcuts the user gave another key.
 */
export function useZoom() {
  const zoom = usePreferencesStore((state) => state.zoom);

  useEffect(() => {
    void setZoom(zoom);
  }, [zoom]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      const key = shortcutKey(event);
      const { singleKeyShortcuts, shortcutKeys } = usePreferencesStore.getState();
      // A field that records a shortcut takes every key.
      if (key === null || !worksInTextFields(key) || !singleKeyShortcuts || (event.target instanceof Element && event.target.closest('[data-records-keys]') !== null)) {
        return;
      }
      const action = actionForKey(key, shortcutKeys);
      if (action !== undefined && isZoomAction(action)) {
        event.preventDefault();
        changeZoom(action);
      }
    }

    // In the capture phase, because dialogs and menus stop some keys.
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, []);
}
