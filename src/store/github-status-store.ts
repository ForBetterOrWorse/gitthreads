import type { UnlistenFn } from '@tauri-apps/api/event';
import { create } from 'zustand';
import type { GithubStatus } from '../ipc/bindings/GithubStatus';
import type { GithubStatusCheck } from '../ipc/bindings/GithubStatusCheck';
import type { ServiceState } from '../ipc/bindings/ServiceState';
import { getGithubStatus } from '../ipc/commands';
import { onGithubStatusChanged } from '../ipc/events';

type GithubStatusState = {
  check: GithubStatusCheck | null;
  load: () => Promise<void>;
  /** Reads the status again after each check, good or failed, since a failed one can leave it stale. */
  subscribe: () => Promise<UnlistenFn>;
};

export const useGithubStatusStore = create<GithubStatusState>()((set, get) => ({
  check: null,
  load: async () => {
    set({ check: await getGithubStatus() });
  },
  subscribe: () =>
    onGithubStatusChanged(() => {
      void get()
        .load()
        .catch(() => undefined);
    }),
}));

/** True when there is no good check, or the last one is stale. */
export function selectIsUnknown(state: GithubStatusState): boolean {
  return state.check === null || state.check.stale;
}

/** The last good check's status, or null when there is none or it is stale. */
export function selectCurrentStatus(state: GithubStatusState): GithubStatus | null {
  return state.check === null || state.check.stale ? null : state.check.status;
}

/** The worst state across GitHub's services and open incidents, or `unknown` when the last good check is missing or stale. */
export function selectOverallState(state: GithubStatusState): ServiceState | 'unknown' {
  return selectCurrentStatus(state)?.overall ?? 'unknown';
}
