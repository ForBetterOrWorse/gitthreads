import type { UnlistenFn } from '@tauri-apps/api/event';
import { create } from 'zustand';
import type { AppUpdate } from '../ipc/bindings/AppUpdate';
import type { AppUpdateError } from '../ipc/bindings/AppUpdateError';
import { getAppUpdate, restartToUpdate } from '../ipc/commands';
import { onAppUpdateChanged } from '../ipc/events';

type AppUpdateStoreState = {
  /** `null` until `get_app_update` answers. */
  appUpdate: AppUpdate | null;
  /** True from a Restart to update press until the install fails. A successful install restarts the app. */
  installing: boolean;
  /** Failed installs since the failure banner was last dismissed. Each one shows and announces the banner. */
  installFailures: number;
  /** Reads the initial state. An `app-update-changed` event that arrived first wins. */
  load: () => Promise<void>;
  subscribe: () => Promise<UnlistenFn>;
  /** Installs the ready version and restarts. Resolves only when the install did not happen. */
  restartToUpdate: () => Promise<void>;
  dismissInstallFailed: () => void;
};

export const useAppUpdateStore = create<AppUpdateStoreState>()((set, get) => ({
  appUpdate: null,
  installing: false,
  installFailures: 0,
  load: async () => {
    const appUpdate = await getAppUpdate();
    set((state) => (state.appUpdate === null ? { appUpdate } : state));
  },
  subscribe: () => onAppUpdateChanged((appUpdate) => set({ appUpdate })),
  restartToUpdate: async () => {
    if (get().installing) {
      return;
    }
    set({ installing: true });
    try {
      await restartToUpdate();
    } catch (error) {
      // `notReady` means an earlier call is still installing, so nothing changes on screen.
      const failed = (error as AppUpdateError).kind === 'installFailed';
      set((state) => ({ installing: false, installFailures: failed ? state.installFailures + 1 : state.installFailures }));
    }
  },
  dismissInstallFailed: () => set({ installFailures: 0 }),
}));
