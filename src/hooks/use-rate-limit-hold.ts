import { useEffect, useState } from 'react';
import { useSyncStore } from '../store/sync-store';

/** When GitHub's rate limit lets requests through again, as an ISO time, or `null` once that time has passed. Renders again when it passes. */
export function useRateLimitHold(): string | null {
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

  return inForce ? resumeAt : null;
}

/**
 * The rate limit the app banner shows, as the latest time anything waits for: the gate's hold while it is in the future,
 * a read waiting to retry (until GitHub answers it), or the inbox sync paused by the limit. `null` while nothing waits
 * on a rate limit, or while the offline banner takes its place.
 */
export function useShownRateLimit(): string | null {
  const hold = useRateLimitHold();
  const waiters = useSyncStore((state) => state.rateLimitWaiters);
  // Only the state and the pause time, so a check that finishes with nothing new does not render the readers again.
  const offline = useSyncStore((state) => state.syncStatus?.state === 'offline');
  const pausedUntil = useSyncStore((state) => (state.syncStatus?.state === 'rateLimited' ? state.syncStatus.resumeAt : null));
  if (offline) {
    return null;
  }
  const times = [hold, ...waiters.values(), pausedUntil].filter((time) => time !== null);
  return times.length === 0 ? null : times.reduce((latest, time) => (Date.parse(time) > Date.parse(latest) ? time : latest));
}
