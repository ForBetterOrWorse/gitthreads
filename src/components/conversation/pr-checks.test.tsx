import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Check } from '../../ipc/bindings/Check';
import type { PullRequestChecks } from '../../ipc/bindings/PullRequestChecks';
import type { AuthMethod } from '../../ipc/bindings/AuthMethod';
import type { ConversationError } from '../../ipc/bindings/ConversationError';
import { useSessionStore } from '../../store/session-store';
import { useSyncStore } from '../../store/sync-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { setAnnouncer } from '../live-region/announce';
import { formatTime } from '../app-shell/format-time';
import { PrChecks } from './pr-checks';

const CHECKS_URL = 'https://github.com/acme/frontend/pull/42/checks';
const TITLE = "Couldn't load PR checks.";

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
  // In the app the checks sit inside the conversation pane, which scrolls; opening a section scrolls that pane.
  beforeEach(() => {
    document.body.style.overflowY = 'auto';
  });

  it('should start the failing group expanded and the others collapsed', async () => {
    installTauriMocks({ fetch_pr_checks: () => mixed });
    render(<PrChecks threadId="t1" checksUrl={CHECKS_URL} />);

    expect(await screen.findByRole('button', { name: '1 failing check' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: '1 successful check' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', { name: '1 skipped check' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('link', { name: 'CI / boom (pull_request)' })).toBeVisible();
    expect(screen.queryByRole('link', { name: 'CI / ok (pull_request)' })).not.toBeInTheDocument();
  });

  it('should show a group as expanded after its button is pressed', async () => {
    installTauriMocks({ fetch_pr_checks: () => mixed });
    render(<PrChecks threadId="t1" checksUrl={CHECKS_URL} />);

    await userEvent.click(await screen.findByRole('button', { name: '1 successful check' }));

    expect(screen.getByRole('button', { name: '1 successful check' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('link', { name: 'CI / ok (pull_request)' })).toBeVisible();
  });

  it('should collapse and expand the whole box from the header button', async () => {
    installTauriMocks({ fetch_pr_checks: () => mixed });
    render(<PrChecks threadId="t1" checksUrl={CHECKS_URL} />);

    const toggle = await screen.findByRole('button', { name: 'PR checks details' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await userEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: '1 failing check' })).not.toBeInTheDocument();
  });

  it('should not render a check without a url as a link', async () => {
    installTauriMocks({ fetch_pr_checks: () => mixed });
    render(<PrChecks threadId="t1" checksUrl={CHECKS_URL} />);

    await userEvent.click(await screen.findByRole('button', { name: '1 skipped check' }));

    expect(screen.getByText('CI / skip (pull_request)')).toBeVisible();
    expect(screen.queryByRole('link', { name: 'CI / skip (pull_request)' })).not.toBeInTheDocument();
  });

  it('should mark a required check and give the heading and counts', async () => {
    installTauriMocks({ fetch_pr_checks: () => mixed });
    render(<PrChecks threadId="t1" checksUrl={CHECKS_URL} />);

    expect(await screen.findByText('Some checks were not successful')).toBeVisible();
    expect(screen.getByText('1 failing, 1 skipped, 1 successful checks')).toBeVisible();
    expect(screen.getByText('Required')).toBeVisible();
  });

  it('should say when the commit has no checks', async () => {
    installTauriMocks({ fetch_pr_checks: () => checks({ state: null }) });
    render(<PrChecks threadId="t1" checksUrl={CHECKS_URL} />);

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
    render(<PrChecks threadId="t1" checksUrl={CHECKS_URL} />);

    expect(await screen.findByText("Couldn't load PR checks.")).toBeVisible();
    await userEvent.click(screen.getAllByRole('button', { name: 'Try again' })[0]);

    expect(await screen.findByText('The latest commit has no checks.')).toBeVisible();
  });

  describe('when the checks fail to load', () => {
    const resumeAt = '2026-06-01T12:30:00Z';
    const cases: { name: string; error: ConversationError; authMethod?: AuthMethod; description: string; action: 'Try again' | 'Open on GitHub' | null }[] = [
      { name: 'offline', error: { kind: 'offline' }, description: "They'll load when you're back online.", action: null },
      { name: 'rate limited', error: { kind: 'rateLimited', resumeAt }, description: `GitHub's rate limit resets at ${formatTime(resumeAt)}.`, action: 'Try again' },
      { name: 'other', error: { kind: 'other', message: 'GitHub rejected the token' }, description: 'GitHub rejected the token', action: 'Try again' },
      { name: 'gone', error: { kind: 'gone' }, description: 'Something went wrong.', action: 'Try again' },
      {
        name: 'forbidden with a token',
        error: { kind: 'forbidden' },
        authMethod: 'pat',
        description: 'GitHub denied access to them. Check that your token can read this repository, or ask an owner of the repository or its organization for access.',
        action: 'Open on GitHub',
      },
      { name: 'forbidden with a GitHub sign-in', error: { kind: 'forbidden' }, authMethod: 'oauth', description: 'GitHub denied access to them. Ask an owner of the repository or its organization for access.', action: 'Open on GitHub' },
      { name: 'restricted by an organization', error: { kind: 'restricted', org: 'acme' }, description: "acme hasn't approved GitThreads. Ask an owner of the organization to approve it.", action: 'Open on GitHub' },
      { name: 'restricted without an organization name', error: { kind: 'restricted', org: null }, description: "This organization hasn't approved GitThreads. Ask an owner of the organization to approve it.", action: 'Open on GitHub' },
      { name: 'not found', error: { kind: 'notFound' }, description: 'The pull request may have been deleted, or you lost access to it.', action: 'Open on GitHub' },
    ];

    beforeEach(() => {
      useSessionStore.setState({ session: null });
      useSyncStore.setState({ syncStatus: null });
      setAnnouncer(null);
    });

    it.each(cases)('should explain a $name failure and offer $action', async ({ error, authMethod, description, action }) => {
      useSessionStore.setState({ session: { status: 'signedIn', account: null, authMethod: authMethod ?? 'oauth', tokenExpiresAt: null, mockMode: true } });
      installTauriMocks({
        fetch_pr_checks: () => {
          throw error;
        },
      });
      render(<PrChecks threadId="t1" checksUrl={CHECKS_URL} />);

      const section = await screen.findByRole('region', { name: 'PR checks' });
      expect(await within(section).findByText(TITLE)).toBeVisible();
      expect(within(section).getByText(description)).toBeVisible();
      for (const name of ['Try again', 'Open on GitHub']) {
        const shown = within(section).queryAllByRole('button', { name }).length > 0;
        expect(shown).toBe(name === action);
      }
    });

    it('should show nothing for a session that ended', async () => {
      installTauriMocks({
        fetch_pr_checks: () => {
          throw { kind: 'sessionEnded' };
        },
      });
      render(<PrChecks threadId="t1" checksUrl={CHECKS_URL} />);

      const section = await screen.findByRole('region', { name: 'PR checks' });
      await waitFor(() => expect(within(section).queryByText('Loading PR checks')).not.toBeInTheDocument());
      expect(within(section).queryByText(TITLE)).not.toBeInTheDocument();
      expect(within(section).queryByRole('button')).not.toBeInTheDocument();
    });

    it('should open the checks page on GitHub', async () => {
      const openLink = vi.fn();
      installTauriMocks({
        open_link: openLink,
        fetch_pr_checks: () => {
          throw { kind: 'notFound' };
        },
      });
      render(<PrChecks threadId="t1" checksUrl={CHECKS_URL} />);

      await userEvent.click((await screen.findAllByRole('button', { name: 'Open on GitHub' }))[0]);

      expect(openLink).toHaveBeenCalledWith({ url: CHECKS_URL });
    });

    it('should keep focus in the section on Try again, and move it to the banner when the retry fails', async () => {
      let rejectRetry!: (reason: ConversationError) => void;
      let calls = 0;
      installTauriMocks({
        fetch_pr_checks: () => {
          calls += 1;
          if (calls === 1) {
            throw { kind: 'other', message: 'boom' };
          }
          return new Promise<PullRequestChecks>((_, reject) => {
            rejectRetry = reject;
          });
        },
      });
      render(<PrChecks threadId="t1" checksUrl={CHECKS_URL} />);
      const section = await screen.findByRole('region', { name: 'PR checks' });
      await within(section).findByText(TITLE);
      expect(section).not.toHaveFocus();

      await userEvent.click(within(section).getAllByRole('button', { name: 'Try again' })[0]);
      expect(section).toHaveFocus();

      await act(async () => rejectRetry({ kind: 'other', message: 'boom again' }));
      await within(section).findByText('boom again');
      expect(within(section).getByRole('region', { name: TITLE })).toHaveFocus();
    });

    it('should refetch when the app comes back online', async () => {
      useSyncStore.setState({ syncStatus: { state: 'offline', lastUpdatedAt: null } });
      let calls = 0;
      installTauriMocks({
        fetch_pr_checks: () => {
          calls += 1;
          if (calls === 1) {
            throw { kind: 'offline' };
          }
          return checks({ state: null });
        },
      });
      render(<PrChecks threadId="t1" checksUrl={CHECKS_URL} />);
      expect(await screen.findByText("They'll load when you're back online.")).toBeVisible();

      act(() => useSyncStore.setState({ syncStatus: { state: 'idle', lastUpdatedAt: null } }));

      expect(await screen.findByText('The latest commit has no checks.')).toBeVisible();
    });

    it('should announce a failure on first load once, and not announce a failed retry', async () => {
      const messages: string[] = [];
      setAnnouncer((message) => messages.push(message));
      installTauriMocks({
        fetch_pr_checks: () => {
          throw { kind: 'other', message: 'boom' };
        },
      });
      render(<PrChecks threadId="t1" checksUrl={CHECKS_URL} />);
      await userEvent.click((await screen.findAllByRole('button', { name: 'Try again' }))[0]);
      await screen.findAllByRole('button', { name: 'Try again' });

      expect(messages).toEqual(["Couldn't load PR checks. boom"]);
    });
  });

  it('should link to all checks when GitHub has more than the first page', async () => {
    installTauriMocks({ fetch_pr_checks: () => checks({ checks: [check()], totalCount: 130 }) });
    render(<PrChecks threadId="t1" checksUrl={CHECKS_URL} />);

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
    const { rerender } = render(<PrChecks threadId="t1" checksUrl={CHECKS_URL} />);
    rerender(<PrChecks threadId="t2" checksUrl={CHECKS_URL} />);
    expect(await screen.findByRole('button', { name: '1 successful check' })).toBeVisible();

    resolveFirst(checks({ checks: [check({ name: 'first' }), check({ name: 'first-b' })] }));
    await Promise.resolve();

    expect(screen.getByRole('button', { name: '1 successful check' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '2 successful checks' })).not.toBeInTheDocument();
  });
});
