import type { UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { create } from 'zustand';
import { onWindowVisibility } from '../ipc/events';

type WindowVisibilityState = {
  /**
   * Nobody can see the window: it is minimized, hidden by the app, or the page reports `hidden` (fully covered, where
   * the platform says so). A visible window that has lost focus is not hidden. It starts `false`, so nothing waits on
   * the first read.
   */
  hidden: boolean;
  /** Reads the window's state and follows changes. */
  subscribe: () => Promise<UnlistenFn>;
};

type Parts = { minimized: boolean; shown: boolean; pageHidden: boolean };

export const useWindowVisibilityStore = create<WindowVisibilityState>()((set) => ({
  hidden: false,
  subscribe: async () => {
    const appWindow = getCurrentWindow();
    const parts: Parts = { minimized: false, shown: true, pageHidden: document.visibilityState === 'hidden' };
    const publish = () => set({ hidden: parts.minimized || !parts.shown || parts.pageHidden });

    // Several reads can be in flight, and only the newest answer counts.
    let latestRead = 0;
    const readNativeState = async () => {
      const read = ++latestRead;
      const [minimized, shown] = await Promise.all([appWindow.isMinimized(), appWindow.isVisible()]);
      if (read === latestRead) {
        parts.minimized = minimized;
        parts.shown = shown;
        publish();
      }
    };
    const handlePageVisibility = () => {
      parts.pageHidden = document.visibilityState === 'hidden';
      publish();
    };
    document.addEventListener('visibilitychange', handlePageVisibility);

    // A minimize or restore raises a resize or a focus change, depending on the platform. A hide or show by the app
    // raises no native event, so the app's own event stands in for it.
    const unlisteners = await Promise.all([appWindow.onResized(() => void readNativeState()), appWindow.onFocusChanged(() => void readNativeState()), onWindowVisibility(() => void readNativeState())]);
    await readNativeState();
    return () => {
      document.removeEventListener('visibilitychange', handlePageVisibility);
      for (const unlisten of unlisteners) {
        unlisten();
      }
    };
  },
}));
