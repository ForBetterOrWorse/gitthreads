import type { UnlistenFn } from '@tauri-apps/api/event';
import { create } from 'zustand';
import type { AppUpdate } from '../ipc/bindings/AppUpdate';
import { getAppUpdate } from '../ipc/commands';
import { onAppUpdateChanged } from '../ipc/events';

type AppUpdateStoreState = {
  /** `null` until `get_app_update` answers. */
  appUpdate: AppUpdate | null;
  /** Reads the initial state. An `app-update-changed` event that arrived first wins. */
  load: () => Promise<void>;
  subscribe: () => Promise<UnlistenFn>;
};

export const useAppUpdateStore = create<AppUpdateStoreState>()((set) => ({
  appUpdate: null,
  load: async () => {
    const appUpdate = await getAppUpdate();
    set((state) => (state.appUpdate === null ? { appUpdate } : state));
  },
  subscribe: () => onAppUpdateChanged((appUpdate) => set({ appUpdate })),
}));
