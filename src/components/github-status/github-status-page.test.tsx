import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { GithubStatusCheck } from '../../ipc/bindings/GithubStatusCheck';
import { useGithubStatusStore } from '../../store/github-status-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { GithubStatusPage } from './github-status-page';

const UPDATE = 'We are <b>investigating</b> slow pushes.';

const goodCheck: GithubStatusCheck = {
  status: {
    overall: 'degraded',
    services: [{ id: 'svc1', name: 'Git Operations', description: 'Performance of git clones, pulls, pushes, and associated operations', state: 'degraded', affectsApp: false }],
    incidents: [
      {
        id: 'abc123',
        name: 'Slow pushes',
        stage: 'investigating',
        impact: 'degraded',
        startedAt: '2026-12-17T15:42:00Z',
        updatedAt: '2026-12-17T15:50:00Z',
        latestUpdate: UPDATE,
        url: 'https://www.githubstatus.com/incidents/abc123',
        serviceIds: [],
      },
    ],
    appOutage: [],
  },
  checkedAt: new Date().toISOString(),
  lastAttemptOk: true,
};

describe('GithubStatusPage', () => {
  beforeEach(() => {
    installTauriMocks({ refresh_github_status: () => undefined });
  });

  it.each([
    { overall: 'operational', unknown: false, showBanner: true },
    { overall: 'operational', unknown: true, showBanner: false },
    { overall: 'degraded', unknown: false, showBanner: false },
  ] as const)('should show an operational banner only for a current operational status: $overall, unknown=$unknown', ({ overall, unknown, showBanner }) => {
    const check = { ...goodCheck, status: { ...goodCheck.status!, overall, incidents: [] } };
    useGithubStatusStore.setState({ check, unknown });
    render(<GithubStatusPage onBack={() => undefined} />);

    expect(screen.queryByText('All systems operational') !== null).toBe(showBanner);
  });

  it("should show an incident's update as text, not markup", () => {
    useGithubStatusStore.setState({ check: goodCheck, unknown: false });
    render(<GithubStatusPage onBack={() => undefined} />);

    expect(screen.getByText(UPDATE)).toBeInTheDocument();
    expect(screen.queryByText('investigating')).not.toBeInTheDocument();
  });

  it('should show the service description from GitHub', () => {
    useGithubStatusStore.setState({ check: goodCheck, unknown: false });
    render(<GithubStatusPage onBack={() => undefined} />);

    expect(screen.getByText('Performance of git clones, pulls, pushes, and associated operations')).toBeInTheDocument();
  });

  it('should show the error text and no sections when there is no good check', () => {
    useGithubStatusStore.setState({ check: { status: null, checkedAt: null, lastAttemptOk: false }, unknown: true });
    render(<GithubStatusPage onBack={() => undefined} />);

    expect(screen.getByText("Couldn't check GitHub status.")).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Services' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Open incidents' })).not.toBeInTheDocument();
  });
});
