import { readOfflineCause } from '../hooks/use-offline-cause';
import { selectGithubUnavailableReason, useSyncStore } from '../store/sync-store';
import type { TriageKind } from '../store/inbox-store';

/**
 * Done and Read cover the whole GitHub thread, so one sent after a pause could hide activity the user never saw. Subscribe and
 * Unsubscribe are held back with them. Bookmark and Mark as unread never reach GitHub, so they stay available.
 */
const NEEDS_GITHUB: ReadonlySet<TriageKind> = new Set(['done', 'read', 'subscribe', 'unsubscribe']);

export function needsGithub(kind: TriageKind): boolean {
  return NEEDS_GITHUB.has(kind);
}

/** The reason an action of this kind is unavailable, given why GitHub is unavailable (`null` while it is reachable). */
export function reasonFor(kind: TriageKind, githubReason: string | null): string | null {
  return needsGithub(kind) ? githubReason : null;
}

/** Why an action of this kind can't run now, read from the stores at call time. `null` while it can. */
export function unavailableReasonNow(kind: TriageKind): string | null {
  return reasonFor(kind, selectGithubUnavailableReason(useSyncStore.getState(), Date.now(), readOfflineCause()));
}
