import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GithubStatusCheck } from '../ipc/bindings/GithubStatusCheck';
import { installTauriMocks } from '../test/tauri-mocks';
import { selectOverallState, useGithubStatusStore } from './github-status-store';

const NOW = new Date('2026-12-17T12:00:00Z');

function check(checkedAt: string | null, overall: 'operational' | 'partialOutage'): GithubStatusCheck {
  const status = { overall, services: [], incidents: [], appOutage: [] };
  return { status: checkedAt === null ? null : status, checkedAt, lastAttemptOk: true };
}

describe('github status store', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(NOW);
    useGithubStatusStore.setState(useGithubStatusStore.getInitialState(), true);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should be unknown when there is no check', async () => {
    installTauriMocks({ get_github_status: () => null });

    await useGithubStatusStore.getState().load();

    expect(selectOverallState(useGithubStatusStore.getState())).toBe('unknown');
  });

  it('should follow the last good check when it is under 15 minutes old', async () => {
    installTauriMocks({ get_github_status: () => check('2026-12-17T11:50:00Z', 'partialOutage') });

    await useGithubStatusStore.getState().load();

    expect(selectOverallState(useGithubStatusStore.getState())).toBe('partialOutage');
  });

  it('should become unknown once the last good check is over 15 minutes old', async () => {
    installTauriMocks({ get_github_status: () => check('2026-12-17T11:50:00Z', 'partialOutage') });
    const unlisten = await useGithubStatusStore.getState().subscribe();
    await useGithubStatusStore.getState().load();

    vi.advanceTimersByTime(6 * 60 * 1000);

    expect(selectOverallState(useGithubStatusStore.getState())).toBe('unknown');
    unlisten();
  });
});
