import { beforeEach, describe, expect, it } from 'vitest';
import type { GithubStatusCheck } from '../ipc/bindings/GithubStatusCheck';
import { installTauriMocks } from '../test/tauri-mocks';
import { selectOverallState, useGithubStatusStore } from './github-status-store';

function check(stale: boolean): GithubStatusCheck {
  return { status: { overall: 'partialOutage', services: [], incidents: [], appOutage: [] }, checkedAt: '2026-12-17T11:50:00Z', stale };
}

describe('github status store', () => {
  beforeEach(() => {
    useGithubStatusStore.setState(useGithubStatusStore.getInitialState(), true);
  });

  it.each([
    { name: 'there is no good check', answer: null, expected: 'unknown' },
    { name: 'the last good check is current', answer: check(false), expected: 'partialOutage' },
    { name: 'the last good check is stale', answer: check(true), expected: 'unknown' },
  ] as const)('should show the overall state as $expected when $name', async ({ answer, expected }) => {
    installTauriMocks({ get_github_status: () => answer });

    await useGithubStatusStore.getState().load();

    expect(selectOverallState(useGithubStatusStore.getState())).toBe(expected);
  });
});
