import { useEffect, useReducer } from 'react';
import { useOfflineCause } from '../../hooks/use-offline-cause';
import { useShownRateLimit } from '../../hooks/use-rate-limit-hold';
import { notTriedIds, runCounts, useDeleteMergedBranchesStore, type Run } from '../../store/delete-merged-branches-store';
import { useSyncStore } from '../../store/sync-store';
import { describeDeleteMergedBranches } from '../feedback/github-errors';
import type { Message } from '../feedback/message';

export type DialogView = {
  banner: Message | null;
  /** The red button: `null` when the dialog offers no delete (every branch is handled, or the sign-in screen answers). */
  deleteButton: { unavailable: boolean; loading: boolean; countdownSeconds: number | null } | null;
};

/** Seconds left until `until` (epoch milliseconds), counting down once a second. `null` while no wait runs. */
function useCountdownSeconds(until: number | null): number | null {
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (until === null) {
      return;
    }
    const timer = setInterval(() => {
      rerender();
      if (Date.now() >= until) {
        clearInterval(timer);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [until]);
  return until === null || Date.now() >= until ? null : Math.ceil((until - Date.now()) / 1000);
}

/** The inbox sync has gone through a good pass since `since`, so GitHub was reachable after it. */
function syncedSince(since: number): (state: ReturnType<typeof useSyncStore.getState>) => boolean {
  return ({ syncStatus }) => syncStatus?.state === 'idle' && syncStatus.lastUpdatedAt !== null && Date.parse(syncStatus.lastUpdatedAt) > since;
}

/** What the dialog shows now and which of its buttons work. Offline and a rate limit come from the same sources as the app banner. */
export function useDeleteMergedBranchesDialogView(): DialogView {
  const confirming = useDeleteMergedBranchesStore((state) => state.confirming !== null);
  const running = useDeleteMergedBranchesStore((state) => state.running);
  const run: Run | null = useDeleteMergedBranchesStore((state) => state.run);
  const offline = useSyncStore((state) => state.syncStatus?.state === 'offline');
  const offlineCause = useOfflineCause();
  const rateLimitedUntil = useShownRateLimit();
  const stoppedAt = run?.stoppedAt ?? null;
  const syncedAfterStop = useSyncStore(stoppedAt === null ? () => false : syncedSince(stoppedAt));
  const countdownSeconds = useCountdownSeconds(run?.retryAt ?? null);

  const gate: Message | null = offline ? describeDeleteMergedBranches({ kind: 'offline', cause: offlineCause }) : rateLimitedUntil !== null ? describeDeleteMergedBranches({ kind: 'rateLimited', resumeAt: rateLimitedUntil }) : null;

  if (confirming) {
    return { banner: gate, deleteButton: { unavailable: gate !== null, loading: false, countdownSeconds: null } };
  }
  if (run === null) {
    return { banner: null, deleteButton: null };
  }
  if (running) {
    return { banner: describeDeleteMergedBranches({ kind: 'running' }), deleteButton: { unavailable: true, loading: true, countdownSeconds: null } };
  }
  const stop = run.stopped;
  if (stop === null) {
    const { deleted, refused } = runCounts(run);
    return { banner: describeDeleteMergedBranches(refused.length > 0 ? { kind: 'someNotDeleted', count: refused.length } : { kind: 'allDeleted', count: deleted }), deleteButton: null };
  }
  if (notTriedIds(run).length === 0) {
    return { banner: null, deleteButton: null };
  }
  switch (stop.kind) {
    case 'offline': {
      // A run's own offline stop reaches the sync only on its next pass, so the button waits for a good pass after the stop.
      const unavailable = gate !== null || !syncedAfterStop;
      return { banner: gate ?? (unavailable ? describeDeleteMergedBranches({ kind: 'offline', cause: offlineCause }) : null), deleteButton: { unavailable, loading: false, countdownSeconds: null } };
    }
    case 'rateLimited':
      return { banner: gate, deleteButton: { unavailable: gate !== null, loading: false, countdownSeconds: null } };
    case 'serverError':
    case 'other':
      return { banner: describeDeleteMergedBranches({ kind: 'serverError' }), deleteButton: { unavailable: countdownSeconds !== null, loading: false, countdownSeconds } };
    case 'signInUnreadable':
      return { banner: describeDeleteMergedBranches({ kind: 'signInUnreadable' }), deleteButton: { unavailable: false, loading: false, countdownSeconds: null } };
    default:
      return { banner: null, deleteButton: null };
  }
}
