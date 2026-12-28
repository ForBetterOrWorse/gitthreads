import type { UnlistenFn } from '@tauri-apps/api/event';
import { create } from 'zustand';
import type { AppUpdate } from '../ipc/bindings/AppUpdate';
import type { AppUpdateError } from '../ipc/bindings/AppUpdateError';
import { getAppUpdate, restartToUpdate } from '../ipc/commands';
import { onAppUpdateChanged } from '../ipc/events';
import { useWhatsNewStore } from './whats-new-store';

/** Why Restart to update did not install. A package file that was gone is downloaded again first, so a download can fail too. */
export type InstallFailure = Extract<AppUpdateError['kind'], 'installFailed' | 'offline' | 'downloadFailed'>;

function isInstallFailure(kind: AppUpdateError['kind']): kind is InstallFailure {
  return kind === 'installFailed' || kind === 'offline' || kind === 'downloadFailed';
}

type AppUpdateStoreState = {
  /** `null` until `get_app_update` answers. */
  appUpdate: AppUpdate | null;
  /** True from a Restart to update press until the install fails. A successful install restarts the app. */
  installing: boolean;
  /** Failed installs since the failure banner was last dismissed. Each one shows and announces the banner. */
  installFailures: number;
  /** Why the latest install failed. Read only while `installFailures` is above 0. */
  lastInstallFailure: InstallFailure;
  /** Reads the initial state, and records the running version so an update is announced. An `app-update-changed` event that arrived first wins. */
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
  lastInstallFailure: 'installFailed',
  load: async () => {
    const appUpdate = await getAppUpdate();
    set((state) => (state.appUpdate === null ? { appUpdate } : state));
    useWhatsNewStore.getState().recordLaunch(appUpdate.currentVersion);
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
      const { kind } = error as AppUpdateError;
      set((state) => (isInstallFailure(kind) ? { installing: false, installFailures: state.installFailures + 1, lastInstallFailure: kind } : { installing: false }));
    }
  },
  dismissInstallFailed: () => set({ installFailures: 0 }),
}));
