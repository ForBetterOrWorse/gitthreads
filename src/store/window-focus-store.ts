import type { UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { create } from 'zustand';

type WindowFocusState = {
  focused: boolean;
  /** Reads the current focus and follows changes. A change that arrives before the read wins. */
  subscribe: () => Promise<UnlistenFn>;
};

export const useWindowFocusStore = create<WindowFocusState>()((set) => ({
  focused: false,
  subscribe: async () => {
    const appWindow = getCurrentWindow();
    let changed = false;
    const unlisten = await appWindow.onFocusChanged(({ payload }) => {
      changed = true;
      set({ focused: payload });
    });
    const focused = await appWindow.isFocused();
    if (!changed) {
      set({ focused });
    }
    return unlisten;
  },
}));
