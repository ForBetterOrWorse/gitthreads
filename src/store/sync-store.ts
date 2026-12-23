import type { UnlistenFn } from '@tauri-apps/api/event';
import { create } from 'zustand';
import type { Inbox } from '../ipc/bindings/Inbox';
import type { SyncStatus } from '../ipc/bindings/SyncStatus';
import { onRateLimitHold, onSyncStatus } from '../ipc/events';
import { describeUnavailable, type SyncFailureKind } from '../components/feedback/github-errors';
import type { OfflineCause } from '../hooks/use-offline-cause';

type SyncFailure = Extract<SyncStatus, { state: SyncFailureKind }>;

type SyncStoreState = {
  syncStatus: SyncStatus | null;
  /** The last failure the sync reported, kept through the retry that follows it and cleared when the sync settles any other way. */
  lastFailure: SyncFailure | null;
  /** Takes a status from the app. */
  setSyncStatus: (status: SyncStatus) => void;
  /** When GitHub's rate limit lets requests through again, as an ISO time. Until then the app sends no GitHub request of that kind. It stays set after the time passes; `selectShownRateLimit` reads it with the clock. */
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

/**
 * The rate limit the app banner shows, as the latest time anything waits for: the gate's hold while it is in the future (at `now`),
 * a read waiting to retry (until GitHub answers it), or the inbox sync paused by the limit. `null` while nothing waits on a rate
 * limit, or while the offline banner takes its place. Every surface that names a rate limit time reads it from here.
 */
/**
 * Whether the first sync since sign-in is loading the inbox and nothing is stopping it. Between checks the state is idle and the load
 * continues. Offline, a rate limit, and a failing sync state their own reason instead.
 */
export function selectLoadingInbox(store: Pick<SyncStoreState, 'syncStatus'>): boolean {
  const status = store.syncStatus;
  return status !== null && status.firstSyncLeft !== null && (status.state === 'syncing' || status.state === 'idle');
}

export function selectShownRateLimit(store: Pick<SyncStoreState, 'syncStatus' | 'rateLimitResumeAt' | 'rateLimitWaiters'>, now: number): string | null {
  const { syncStatus, rateLimitResumeAt, rateLimitWaiters } = store;
  if (syncStatus?.state === 'offline') {
    return null;
  }
  const hold = rateLimitResumeAt !== null && Date.parse(rateLimitResumeAt) > now ? rateLimitResumeAt : null;
  const pausedUntil = syncStatus?.state === 'rateLimited' ? syncStatus.resumeAt : null;
  const times = [hold, ...rateLimitWaiters.values(), pausedUntil].filter((time) => time !== null);
  return times.length === 0 ? null : times.reduce((latest, time) => (Date.parse(time) > Date.parse(latest) ? time : latest));
}

/** Why a request that needs GitHub can't go out now (offline, or the shown rate limit), or `null` while it can. `offlineCause` only words the offline reason. */
export function selectGithubUnavailableReason(store: Pick<SyncStoreState, 'syncStatus' | 'rateLimitResumeAt' | 'rateLimitWaiters'>, now: number, offlineCause: OfflineCause): string | null {
  return describeUnavailable(store.syncStatus?.state === 'offline' ? offlineCause : null, selectShownRateLimit(store, now));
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
