import type { UnlistenFn } from '@tauri-apps/api/event';
import { create } from 'zustand';
import type { Inbox } from '../ipc/bindings/Inbox';
import type { SyncStatus } from '../ipc/bindings/SyncStatus';
import { onRateLimitHold, onSyncStatus } from '../ipc/events';
import type { SyncFailureKind } from '../components/feedback/github-errors';

type SyncFailure = Extract<SyncStatus, { state: SyncFailureKind }>;

type SyncStoreState = {
  syncStatus: SyncStatus | null;
  /** The last failure the sync reported, kept through the retry that follows it and cleared when the sync settles any other way. */
  lastFailure: SyncFailure | null;
  /** Takes a status from the app. */
  setSyncStatus: (status: SyncStatus) => void;
  /** When GitHub's rate limit lets requests through again, as an ISO time. Until then the app sends no GitHub request of that kind. It stays set after the time passes; `useRateLimitHold` reads it with the clock. */
  rateLimitResumeAt: string | null;
  /** Reads waiting to retry after a rate limit, by fetch name and key, with the time each retries at. A read stays here while its retry runs, so the app banner stays up until it is answered. */
  rateLimitWaiters: ReadonlyMap<string, string>;
  setRateLimitWaiter: (id: string, resumeAt: string | null) => void;
  /** Takes the status and rate limit of the launch snapshot. An event that arrived first wins. */
  applySnapshot: (snapshot: Pick<Inbox, 'sync' | 'rateLimitHold'>) => void;
  subscribe: () => Promise<UnlistenFn>;
};

function isFailure(status: SyncStatus): status is SyncFailure {
  return status.state === 'failing' || status.state === 'signInUnreadable';
}

/** A failure carries through `syncing`, the retry that follows it, and ends when the sync settles any other way. */
function failureAfter(previous: SyncFailure | null, status: SyncStatus): SyncFailure | null {
  if (isFailure(status)) {
    return status;
  }
  return status.state === 'syncing' ? previous : null;
}

/**
 * Which banner the sync failure gets: the failure on screen, or the last one while its retry runs.
 * A retry that ends offline or rate limited drops it, since those have their own banner.
 */
export function selectSyncFailureBanner(store: Pick<SyncStoreState, 'syncStatus' | 'lastFailure'>): 'none' | SyncFailureKind {
  const status = store.syncStatus;
  if (status === null) {
    return 'none';
  }
  if (isFailure(status)) {
    return status.state;
  }
  return status.state === 'syncing' && store.lastFailure !== null ? store.lastFailure.state : 'none';
}

/** When GitThreads tries again after a failing sync: the time of the last failure while a retry runs, `null` otherwise. */
export function selectFailingRetryAt(store: Pick<SyncStoreState, 'syncStatus' | 'lastFailure'>): string | null {
  const shown = store.syncStatus !== null && isFailure(store.syncStatus) ? store.syncStatus : store.lastFailure;
  return selectSyncFailureBanner(store) === 'failing' && shown?.state === 'failing' ? shown.retryAt : null;
}

export const useSyncStore = create<SyncStoreState>()((set) => ({
  syncStatus: null,
  lastFailure: null,
  setSyncStatus: (status) => set((state) => ({ syncStatus: status, lastFailure: failureAfter(state.lastFailure, status) })),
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
      lastFailure: state.syncStatus === null ? failureAfter(null, sync) : state.lastFailure,
      rateLimitResumeAt: state.rateLimitResumeAt ?? rateLimitHold?.resumeAt ?? null,
    }));
  },
  subscribe: async () => {
    const unlisteners = await Promise.all([onSyncStatus((status) => useSyncStore.getState().setSyncStatus(status)), onRateLimitHold(({ resumeAt }) => set({ rateLimitResumeAt: resumeAt }))]);
    return () => unlisteners.forEach((unlisten) => unlisten());
  },
}));
