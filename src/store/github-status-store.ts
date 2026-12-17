import type { UnlistenFn } from '@tauri-apps/api/event';
import { create } from 'zustand';
import type { GithubStatusCheck } from '../ipc/bindings/GithubStatusCheck';
import type { ServiceState } from '../ipc/bindings/ServiceState';
import { getGithubStatus } from '../ipc/commands';
import { onGithubStatusChanged } from '../ipc/events';

/** A check older than this no longer says what GitHub's state is now. */
export const STALE_AFTER_MS = 15 * 60 * 1000;
const RECHECK_MS = 60 * 1000;

type GithubStatusState = {
  check: GithubStatusCheck | null;
  /** True when there is no good check, or the last one is more than 15 minutes old. */
  unknown: boolean;
  load: () => Promise<void>;
  /** Reads the status again on each check, and re-evaluates staleness every minute. */
  subscribe: () => Promise<UnlistenFn>;
};

function isUnknown(check: GithubStatusCheck | null): boolean {
  if (check?.status == null || check.checkedAt === null) {
    return true;
  }
  return Date.now() - new Date(check.checkedAt).getTime() > STALE_AFTER_MS;
}

export const useGithubStatusStore = create<GithubStatusState>()((set, get) => ({
  check: null,
  unknown: true,
  load: async () => {
    const check = await getGithubStatus();
    set({ check, unknown: isUnknown(check) });
  },
  subscribe: async () => {
    const timer = setInterval(() => set({ unknown: isUnknown(get().check) }), RECHECK_MS);
    const unlisten = await onGithubStatusChanged(() => {
      void get()
        .load()
        .catch(() => undefined);
    });
    return () => {
      clearInterval(timer);
      unlisten();
    };
  },
}));

export function selectIsUnknown(state: GithubStatusState): boolean {
  return state.unknown;
}

/** The worst state across GitHub's services and open incidents, or `unknown` when the last good check is missing or stale. */
export function selectOverallState(state: GithubStatusState): ServiceState | 'unknown' {
  return state.unknown || state.check?.status == null ? 'unknown' : state.check.status.overall;
}
