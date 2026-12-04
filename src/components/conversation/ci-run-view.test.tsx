import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { CiJob } from '../../ipc/bindings/CiJob';
import type { CiRun } from '../../ipc/bindings/CiRun';
import { installTauriMocks } from '../../test/tauri-mocks';
import { makeCiRun } from './conversation-fixtures';
import { CiRunTitle, CiRunView, formatDuration, formatOutcome } from './ci-run-view';

const RUN_URL = 'https://github.com/acme/frontend/actions/runs/142';

function makeJob(overrides: Partial<CiJob> = {}): CiJob {
  return { name: 'lint', conclusion: 'success', startedAt: '2026-06-01T12:00:00Z', completedAt: '2026-06-01T12:01:36Z', htmlUrl: `${RUN_URL}/job/1`, failedStep: null, ...overrides };
}

function foundRun(jobs: CiJob[], totalJobs = jobs.length): CiRun {
  return makeCiRun({
    result: { kind: 'found', runNumber: 142, htmlUrl: RUN_URL, headSha: 'a1b2c3d4e5f6', commitHeadline: 'fix: handle empty list', startedAt: null, jobs, totalJobs },
  });
}

describe('formatDuration', () => {
  it.each([
    ['2026-06-01T12:00:00Z', '2026-06-01T12:00:10Z', '10 seconds'],
    ['2026-06-01T12:00:00Z', '2026-06-01T12:00:01Z', '1 second'],
    ['2026-06-01T12:00:00Z', '2026-06-01T12:01:36Z', '1 minute and 36 seconds'],
    ['2026-06-01T12:00:00Z', '2026-06-01T12:03:00Z', '3 minutes'],
    ['2026-06-01T12:00:00Z', '2026-06-01T13:00:00Z', '1 hour'],
    ['2026-06-01T12:00:00Z', '2026-06-01T14:02:03Z', '2 hours, 2 minutes and 3 seconds'],
    ['2026-06-01T12:00:00Z', '2026-06-01T12:00:00Z', '0 seconds'],
    [null, '2026-06-01T12:00:10Z', null],
    ['2026-06-01T12:00:00Z', null, null],
    ['2026-06-01T12:00:10Z', '2026-06-01T12:00:00Z', null],
  ])('should format %s to %s as %s', (start, end, expected) => {
    expect(formatDuration(start, end)).toBe(expected);
  });
});

describe('formatOutcome', () => {
  it('should leave out the duration for a skipped job', () => {
    expect(formatOutcome('skipped', '2026-06-01T12:00:00Z', '2026-06-01T12:00:05Z')).toBe('Skipped');
  });

  it('should show only the outcome word when a time is missing', () => {
    expect(formatOutcome('failure', null, '2026-06-01T12:00:05Z')).toBe('Failed');
  });
});

describe('CiRunTitle', () => {
  it.each([
    ['CI workflow run failed for feat/login-form branch', 'feat/login-form'],
    ['CI workflow run failed for main branch', 'feat/login-form'],
  ])('should keep the whole title %s when the branch is %s', (title, branch) => {
    const { container } = render(<CiRunTitle title={title} branch={branch} />);

    expect(container).toHaveTextContent(title);
  });
});

describe('CiRunView', () => {
  it("should show each job's outcome and duration and the failed step", () => {
    const jobs = [
      makeJob(),
      makeJob({ name: 'test', conclusion: 'failure', completedAt: '2026-06-01T12:00:10Z', failedStep: 'Run unit tests' }),
      makeJob({ name: 'deploy', conclusion: 'skipped', completedAt: null }),
      makeJob({ name: 'docs', conclusion: null, completedAt: null }),
    ];
    render(<CiRunView ciRun={foundRun(jobs)} />);

    expect(screen.getByRole('heading', { name: 'CI: Some checks were not successful' })).toBeInTheDocument();
    const rows = within(screen.getByRole('list', { name: 'Checks' })).getAllByRole('listitem');
    expect(within(rows[0]).getByRole('img', { name: 'Succeeded' })).toBeInTheDocument();
    expect(within(rows[0]).getByText('Succeeded in 1 minute and 36 seconds')).toBeInTheDocument();
    expect(within(rows[1]).getByRole('img', { name: 'Failed' })).toBeInTheDocument();
    expect(within(rows[1]).getByText('Failed in 10 seconds')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Failed step: Run unit tests')).toBeInTheDocument();
    expect(within(rows[2]).getByText('Skipped')).toBeInTheDocument();
    expect(within(rows[3]).queryByRole('img')).not.toBeInTheDocument();
    expect(rows[3]).toHaveTextContent(/^CI \/ docs$/);
  });

  it('should show the count of hidden jobs only when the run has more jobs than were fetched', async () => {
    const { rerender } = render(<CiRunView ciRun={foundRun([makeJob()], 141)} />);
    expect(screen.getByRole('link', { name: '+ 140 more checks on GitHub' })).toBeInTheDocument();

    rerender(<CiRunView ciRun={foundRun([makeJob()], 1)} />);
    expect(screen.queryByText(/more checks? on GitHub/)).not.toBeInTheDocument();
  });

  it('should open the run from the primary button and the job page from a job name', async () => {
    const user = userEvent.setup();
    const openLink = vi.fn();
    installTauriMocks({ open_link: openLink });
    render(<CiRunView ciRun={foundRun([makeJob()])} />);

    await user.click(screen.getByRole('button', { name: 'Open on GitHub' }));
    await user.click(screen.getByRole('link', { name: 'CI / lint' }));

    expect(openLink).toHaveBeenNthCalledWith(1, { url: RUN_URL });
    expect(openLink).toHaveBeenNthCalledWith(2, { url: `${RUN_URL}/job/1` });
  });

  it('should show a run that failed at startup without a checks list', () => {
    render(<CiRunView ciRun={{ ...foundRun([]), outcome: 'startupFailure' }} />);

    expect(screen.getByRole('heading', { name: 'CI: Workflow run failed at startup' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open on GitHub' })).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Checks' })).not.toBeInTheDocument();
  });

  it.each(['noMatch', 'ambiguous'] as const)('should say a %s run has no details and open the failed runs on GitHub', async (kind) => {
    const user = userEvent.setup();
    const openLink = vi.fn();
    installTauriMocks({ open_link: openLink });
    const ciRun = makeCiRun({ result: { kind } });
    render(<CiRunView ciRun={ciRun} />);

    expect(screen.getByRole('heading', { name: 'CI: Some checks were not successful' })).toBeInTheDocument();
    expect(screen.getByText("Details for this notification aren't available.")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open on GitHub' }));

    expect(openLink).toHaveBeenCalledWith({ url: ciRun.runsUrl });
  });
});
