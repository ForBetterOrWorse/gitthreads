import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Check } from '../../ipc/bindings/Check';
import type { PullRequestChecks } from '../../ipc/bindings/PullRequestChecks';
import { installTauriMocks } from '../../test/tauri-mocks';
import { PrChecks } from './pr-checks';

function check(overrides: Partial<Check> = {}): Check {
  return { name: 'lint', workflowName: 'CI', event: 'pull_request', status: 'completed', conclusion: 'success', startedAt: null, completedAt: null, url: 'https://github.com/acme/frontend/actions/runs/1/job/2', isRequired: false, ...overrides };
}

function checks(overrides: Partial<PullRequestChecks> = {}): PullRequestChecks {
  return { state: 'failure', checks: [], totalCount: overrides.checks?.length ?? 0, checksUrl: 'https://github.com/acme/frontend/pull/42/checks', ...overrides };
}

const mixed = checks({
  checks: [check({ name: 'boom', conclusion: 'failure', isRequired: true }), check({ name: 'ok' }), check({ name: 'skip', conclusion: 'skipped', url: null })],
});

describe('PrChecks', () => {
  it('should start the failing group expanded and the others collapsed', async () => {
    installTauriMocks({ fetch_pr_checks: () => mixed });
    render(<PrChecks threadId="t1" />);

    expect(await screen.findByRole('button', { name: '1 failing check' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: '1 successful check' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', { name: '1 skipped check' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('link', { name: 'CI / boom (pull_request)' })).toBeVisible();
    expect(screen.queryByRole('link', { name: 'CI / ok (pull_request)' })).not.toBeInTheDocument();
  });

  it('should show a group as expanded after its button is pressed', async () => {
    installTauriMocks({ fetch_pr_checks: () => mixed });
    render(<PrChecks threadId="t1" />);

    await userEvent.click(await screen.findByRole('button', { name: '1 successful check' }));

    expect(screen.getByRole('button', { name: '1 successful check' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('link', { name: 'CI / ok (pull_request)' })).toBeVisible();
  });

  it('should collapse and expand the whole box from the header button', async () => {
    installTauriMocks({ fetch_pr_checks: () => mixed });
    render(<PrChecks threadId="t1" />);

    const toggle = await screen.findByRole('button', { name: 'PR checks details' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: '1 failing check' })).not.toBeInTheDocument();
  });

  it('should not render a check without a url as a link', async () => {
    installTauriMocks({ fetch_pr_checks: () => mixed });
    render(<PrChecks threadId="t1" />);

    await userEvent.click(await screen.findByRole('button', { name: '1 skipped check' }));

    expect(screen.getByText('CI / skip (pull_request)')).toBeVisible();
    expect(screen.queryByRole('link', { name: 'CI / skip (pull_request)' })).not.toBeInTheDocument();
  });

  it('should mark a required check and give the heading and counts', async () => {
    installTauriMocks({ fetch_pr_checks: () => mixed });
    render(<PrChecks threadId="t1" />);

    expect(await screen.findByText('Some checks were not successful')).toBeVisible();
    expect(screen.getByText('1 failing, 1 skipped, 1 successful checks')).toBeVisible();
    expect(screen.getByText('Required')).toBeVisible();
  });

  it('should say when the commit has no checks', async () => {
    installTauriMocks({ fetch_pr_checks: () => checks({ state: null }) });
    render(<PrChecks threadId="t1" />);

    expect(await screen.findByText('The latest commit has no checks.')).toBeVisible();
  });

  it('should offer to try again after a load failure and show the checks when the retry works', async () => {
    let calls = 0;
    installTauriMocks({
      fetch_pr_checks: () => {
        calls += 1;
        if (calls === 1) {
          throw { kind: 'other', message: 'boom' };
        }
        return checks({ state: null });
      },
    });
    render(<PrChecks threadId="t1" />);

    expect(await screen.findByText("Couldn't load PR checks.")).toBeVisible();
    await userEvent.click(screen.getAllByRole('button', { name: 'Try again' })[0]);

    expect(await screen.findByText('The latest commit has no checks.')).toBeVisible();
  });

  it('should link to all checks when GitHub has more than the first page', async () => {
    installTauriMocks({ fetch_pr_checks: () => checks({ checks: [check()], totalCount: 130 }) });
    render(<PrChecks threadId="t1" />);

    const section = await screen.findByRole('region', { name: 'PR checks' });
    expect(await within(section).findByText(/Showing 1 of 130 checks\./)).toBeVisible();
    expect(within(section).getByRole('link', { name: 'See all checks on GitHub' })).toHaveAttribute('href', 'https://github.com/acme/frontend/pull/42/checks');
  });

  it('should ignore a response for a thread that is no longer open', async () => {
    let resolveFirst!: (value: PullRequestChecks) => void;
    const first = new Promise<PullRequestChecks>((resolve) => {
      resolveFirst = resolve;
    });
    const fetchChecks = vi.fn((args: { threadId: string }) => (args.threadId === 't1' ? first : checks({ checks: [check({ name: 'second' })] })));
    installTauriMocks({ fetch_pr_checks: fetchChecks });
    const { rerender } = render(<PrChecks threadId="t1" />);
    rerender(<PrChecks threadId="t2" />);
    expect(await screen.findByRole('button', { name: '1 successful check' })).toBeVisible();

    resolveFirst(checks({ checks: [check({ name: 'first' }), check({ name: 'first-b' })] }));
    await Promise.resolve();

    expect(screen.getByRole('button', { name: '1 successful check' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '2 successful checks' })).not.toBeInTheDocument();
  });
});
