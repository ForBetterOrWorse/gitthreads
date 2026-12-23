import { useEffect, useState } from 'react';
import { selectGithubUnavailableReason, selectShownRateLimit, useSyncStore } from '../store/sync-store';
import { useOfflineCause } from './use-offline-cause';

/** Renders again when the gate's hold passes, so a selector that reads the clock sees the hold end. */
function useRerenderWhenHoldEnds(): void {
  const resumeAt = useSyncStore((state) => state.rateLimitResumeAt);
  const [, setClock] = useState(0);
  const inForce = resumeAt !== null && Date.parse(resumeAt) > Date.now();

  useEffect(() => {
    if (!inForce) {
      return;
    }
    const timer = setTimeout(() => setClock((value) => value + 1), Date.parse(resumeAt) - Date.now());
    return () => clearTimeout(timer);
  }, [inForce, resumeAt]);
}

/** The rate limit the app banner shows (see `selectShownRateLimit`), or `null`. Renders again when the gate's hold passes. */
export function useShownRateLimit(): string | null {
  useRerenderWhenHoldEnds();
  return useSyncStore((state) => selectShownRateLimit(state, Date.now()));
}

/** Why a request that needs GitHub can't go out now (offline, or a rate limit), or `null`. Renders again when the gate's hold passes. */
export function useGithubUnavailableReason(): string | null {
  useRerenderWhenHoldEnds();
  const offlineCause = useOfflineCause();
  return useSyncStore((state) => selectGithubUnavailableReason(state, Date.now(), offlineCause));
}
