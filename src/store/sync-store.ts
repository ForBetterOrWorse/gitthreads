import type { UnlistenFn } from '@tauri-apps/api/event';
import { create } from 'zustand';
import type { SyncStatus } from '../ipc/bindings/SyncStatus';
import { getInbox } from '../ipc/commands';
import { onSyncStatus } from '../ipc/events';

type SyncStoreState = {
  syncStatus: SyncStatus | null;
  /** Reads the initial status. A `sync-status` event that arrived first wins. */
  load: () => Promise<void>;
  subscribe: () => Promise<UnlistenFn>;
};

export const useSyncStore = create<SyncStoreState>()((set) => ({
  syncStatus: null,
  load: async () => {
    const { sync } = await getInbox();
    set((state) => (state.syncStatus === null ? { syncStatus: sync } : state));
  },
  subscribe: () => onSyncStatus((syncStatus) => set({ syncStatus })),
}));
