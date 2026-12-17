import { render, screen, within } from '@testing-library/react';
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
        stage: 'identified',
        impact: 'degraded',
        startedAt: '2026-12-17T15:42:00Z',
        updatedAt: '2026-12-17T15:50:00Z',
        updates: [
          { stage: 'identified', body: UPDATE, displayAt: '2026-12-17T15:50:00Z' },
          { stage: 'investigating', body: 'We are investigating the issue.', displayAt: '2026-12-17T15:42:00Z' },
        ],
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

  it('should render incident updates newest first as plain text with UTC times and no incident link', () => {
    useGithubStatusStore.setState({ check: goodCheck, unknown: false });
    render(<GithubStatusPage onBack={() => undefined} />);

    const article = screen.getByRole('article');
    const updates = within(article).getByRole('list');
    const [newest, oldest] = within(updates).getAllByRole('listitem');
    const expectedUtcTime = new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'UTC',
    }).format(new Date('2026-12-17T15:50:00Z'));
    const newestTime = within(newest).getByText(`${expectedUtcTime} UTC`, { selector: 'time' });

    expect(newest).toHaveTextContent(`Identified - ${UPDATE}`);
    expect(newestTime).toHaveAttribute('dateTime', '2026-12-17T15:50:00Z');
    expect(oldest).toHaveTextContent('Investigating - We are investigating the issue.');
    expect(screen.queryByRole('button', { name: 'Read more on githubstatus.com' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open githubstatus.com' })).toBeInTheDocument();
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
