import type { UnlistenFn } from '@tauri-apps/api/event';
import { create } from 'zustand';
import type { Inbox } from '../ipc/bindings/Inbox';
import type { SyncStatus } from '../ipc/bindings/SyncStatus';
import { onRateLimitHold, onSyncStatus } from '../ipc/events';

type SyncStoreState = {
  syncStatus: SyncStatus | null;
  /** When GitHub's rate limit lets requests through again, as an ISO time. Until then the app sends no GitHub request of that kind. It stays set after the time passes; `useRateLimitHold` reads it with the clock. */
  rateLimitResumeAt: string | null;
  /** Reads waiting to retry after a rate limit, by fetch name and key, with the time each retries at. A read stays here while its retry runs, so the app banner stays up until it is answered. */
  rateLimitWaiters: ReadonlyMap<string, string>;
  setRateLimitWaiter: (id: string, resumeAt: string | null) => void;
  /** Takes the status and rate limit of the launch snapshot. An event that arrived first wins. */
  applySnapshot: (snapshot: Pick<Inbox, 'sync' | 'rateLimitHold'>) => void;
  subscribe: () => Promise<UnlistenFn>;
};

export const useSyncStore = create<SyncStoreState>()((set) => ({
  syncStatus: null,
  rateLimitResumeAt: null,
  rateLimitWaiters: new Map(),
  setRateLimitWaiter: (id, resumeAt) =>
    set((state) => {
      if (resumeAt === null ? !state.rateLimitWaiters.has(id) : state.rateLimitWaiters.get(id) === resumeAt) {
        return state;
      }
      const rateLimitWaiters = new Map(state.rateLimitWaiters);
      if (resumeAt === null) {
        rateLimitWaiters.delete(id);
      } else {
        rateLimitWaiters.set(id, resumeAt);
      }
      return { rateLimitWaiters };
    }),
  applySnapshot: ({ sync, rateLimitHold }) => {
    set((state) => ({
      syncStatus: state.syncStatus ?? sync,
      rateLimitResumeAt: state.rateLimitResumeAt ?? rateLimitHold?.resumeAt ?? null,
    }));
  },
  subscribe: async () => {
    const unlisteners = await Promise.all([onSyncStatus((syncStatus) => set({ syncStatus })), onRateLimitHold(({ resumeAt }) => set({ rateLimitResumeAt: resumeAt }))]);
    return () => unlisteners.forEach((unlisten) => unlisten());
  },
}));
