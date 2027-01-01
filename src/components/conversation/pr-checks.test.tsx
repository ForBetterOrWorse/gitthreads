import { act, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Check } from '../../ipc/bindings/Check';
import type { PullRequestChecks } from '../../ipc/bindings/PullRequestChecks';
import type { ConversationError } from '../../ipc/bindings/ConversationError';
import { useSessionStore } from '../../store/session-store';
import { useSyncStore } from '../../store/sync-store';
import { useWindowVisibilityStore } from '../../store/window-visibility-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { setAnnouncer } from '../live-region/announce';
import { PrChecks } from './pr-checks';

const CHECKS_URL = 'https://github.com/acme/frontend/pull/42/checks';
const TITLE = "Couldn't load PR checks.";
const UPDATED_AT = '2026-06-01T00:00:00Z';
const onPullRequestError = vi.fn();

function check(overrides: Partial<Check> = {}): Check {
  return { name: 'lint', workflowName: 'CI', event: 'pull_request', status: 'completed', conclusion: 'success', startedAt: null, completedAt: null, url: 'https://github.com/acme/frontend/actions/runs/1/job/2', isRequired: false, ...overrides };
}

function checks(overrides: Partial<PullRequestChecks> = {}): PullRequestChecks {
  return {
    state: 'failure',
    headRefOid: 'abcdef0123456789abcdef0123456789abcdef01',
    mergeConflicts: false,
    autoMerge: false,
    checks: [],
    totalCount: overrides.checks?.length ?? 0,
    checksUrl: 'https://github.com/acme/frontend/pull/42/checks',
    conversationOutdated: false,
    stack: null,
    ...overrides,
  };
}

const mixed = checks({
  checks: [check({ name: 'boom', conclusion: 'failure', isRequired: true }), check({ name: 'ok' }), check({ name: 'skip', conclusion: 'skipped', url: null })],
});

describe('PrChecks', () => {
  // In the app the checks sit inside the conversation pane, which scrolls; opening a section scrolls that pane.
  beforeEach(() => {
    onPullRequestError.mockClear();
    document.body.style.overflowY = 'auto';
    useWindowVisibilityStore.setState({ hidden: false });
  });

  it('should show every check directly in the expanded box', async () => {
    installTauriMocks({ fetch_pr_checks: () => mixed });
    render(<PrChecks shown threadId="t1" updatedAt={UPDATED_AT} checksUrl={CHECKS_URL} onPullRequestError={onPullRequestError} onHeadCommit={() => undefined} onStack={() => undefined} onConversationOutdated={() => undefined} statedAbove={[]} />);

    expect(await screen.findByRole('link', { name: 'CI / boom (pull_request)' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'CI / ok (pull_request)' })).toBeVisible();
    expect(screen.getByText('CI / skip (pull_request)')).toBeVisible();
  });

  it('should collapse and expand the whole box from the header button', async () => {
    installTauriMocks({ fetch_pr_checks: () => mixed });
    render(<PrChecks shown threadId="t1" updatedAt={UPDATED_AT} checksUrl={CHECKS_URL} onPullRequestError={onPullRequestError} onHeadCommit={() => undefined} onStack={() => undefined} onConversationOutdated={() => undefined} statedAbove={[]} />);

    const toggle = await screen.findByRole('button', { name: 'Some checks were not successful' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(toggle).toHaveAccessibleDescription('1 failing, 1 skipped, 1 successful checks');
    await userEvent.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: 'CI / boom (pull_request)' })).not.toBeInTheDocument();
  });

  it('should hide only the checks of the group that is collapsed', async () => {
    installTauriMocks({ fetch_pr_checks: () => mixed });
    render(<PrChecks shown threadId="t1" updatedAt={UPDATED_AT} checksUrl={CHECKS_URL} onPullRequestError={onPullRequestError} onHeadCommit={() => undefined} onStack={() => undefined} onConversationOutdated={() => undefined} statedAbove={[]} />);

    const successful = await screen.findByRole('button', { name: '1 successful check' });
    await userEvent.click(successful);

    expect(successful).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', { name: 'CI / ok (pull_request)' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'CI / boom (pull_request)' })).toBeVisible();
  });

  it('should scroll the reopened list into view once it has opened', async () => {
    installTauriMocks({ fetch_pr_checks: () => mixed });
    render(<PrChecks shown threadId="t1" updatedAt={UPDATED_AT} checksUrl={CHECKS_URL} onPullRequestError={onPullRequestError} onHeadCommit={() => undefined} onStack={() => undefined} onConversationOutdated={() => undefined} statedAbove={[]} />);
    const toggle = await screen.findByRole('button', { name: 'Some checks were not successful' });
    await userEvent.click(toggle);
    await userEvent.click(toggle);

    // jsdom does no layout: the opened box ends 60px below the bottom of the pane.
    const layout = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return (this === document.body ? { top: 0, bottom: 500 } : { top: 300, bottom: 560 }) as DOMRect;
    });
    try {
      const [list] = screen.getAllByRole('list');
      const ended = createEvent.transitionEnd(list);
      Object.defineProperty(ended, 'propertyName', { value: 'grid-template-rows' });
      fireEvent(list, ended);

      expect(document.body.scrollTop).toBe(60);
    } finally {
      layout.mockRestore();
      document.body.scrollTop = 0;
    }
  });

  it('should not render a check without a url as a link', async () => {
    installTauriMocks({ fetch_pr_checks: () => mixed });
    render(<PrChecks shown threadId="t1" updatedAt={UPDATED_AT} checksUrl={CHECKS_URL} onPullRequestError={onPullRequestError} onHeadCommit={() => undefined} onStack={() => undefined} onConversationOutdated={() => undefined} statedAbove={[]} />);

    expect(await screen.findByText('CI / skip (pull_request)')).toBeVisible();
    expect(screen.queryByRole('link', { name: 'CI / skip (pull_request)' })).not.toBeInTheDocument();
  });

  it('should say that a draft cannot be merged when the commit has no checks', async () => {
    installTauriMocks({ fetch_pr_checks: () => checks({ state: null }) });
    render(
      <PrChecks shown isDraft threadId="t1" updatedAt={UPDATED_AT} checksUrl={CHECKS_URL} onPullRequestError={onPullRequestError} onHeadCommit={() => undefined} onStack={() => undefined} onConversationOutdated={() => undefined} statedAbove={[]} />
    );

    expect(await screen.findByText("Draft pull requests can't be merged.")).toBeVisible();
  });

  it('should say that workflows need approval when the commit has no checks', async () => {
    installTauriMocks({ fetch_pr_checks: () => checks({ state: null }) });
    render(
      <PrChecks
        shown
        workflowsNeedApproval
        threadId="t1"
        updatedAt={UPDATED_AT}
        checksUrl={CHECKS_URL}
        onPullRequestError={onPullRequestError}
        onHeadCommit={() => undefined}
        onStack={() => undefined}
        onConversationOutdated={() => undefined}
        statedAbove={[]}
      />
    );

    expect(await screen.findByText('Workflows need your approval')).toBeVisible();
  });

  it('should show nothing when the commit has no checks', async () => {
    installTauriMocks({ fetch_pr_checks: () => checks({ state: null }) });
    render(<PrChecks shown threadId="t1" updatedAt={UPDATED_AT} checksUrl={CHECKS_URL} onPullRequestError={onPullRequestError} onHeadCommit={() => undefined} onStack={() => undefined} onConversationOutdated={() => undefined} statedAbove={[]} />);

    expect(screen.getByRole('region', { name: 'PR checks' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'PR checks' })).not.toBeInTheDocument());
  });

  it('should show merge conflicts when the commit has no checks', async () => {
    installTauriMocks({ fetch_pr_checks: () => checks({ state: null, mergeConflicts: true }) });
    render(<PrChecks shown threadId="t1" updatedAt={UPDATED_AT} checksUrl={CHECKS_URL} onPullRequestError={onPullRequestError} onHeadCommit={() => undefined} onStack={() => undefined} onConversationOutdated={() => undefined} statedAbove={[]} />);

    expect(await screen.findByText('This branch has conflicts that must be resolved')).toBeVisible();
  });

  it('should say that auto-merge is on when the commit has no checks', async () => {
    installTauriMocks({ fetch_pr_checks: () => checks({ state: null, autoMerge: true }) });
    render(<PrChecks shown threadId="t1" updatedAt={UPDATED_AT} checksUrl={CHECKS_URL} onPullRequestError={onPullRequestError} onHeadCommit={() => undefined} onStack={() => undefined} onConversationOutdated={() => undefined} statedAbove={[]} />);

    expect(await screen.findByText('This pull request will automatically merge when it meets the merge requirements.')).toBeVisible();
  });

  it('should keep the conflict visible when check details are collapsed', async () => {
    installTauriMocks({ fetch_pr_checks: () => ({ ...mixed, mergeConflicts: true }) });
    render(<PrChecks shown threadId="t1" updatedAt={UPDATED_AT} checksUrl={CHECKS_URL} onPullRequestError={onPullRequestError} onHeadCommit={() => undefined} onStack={() => undefined} onConversationOutdated={() => undefined} statedAbove={[]} />);

    await userEvent.click(await screen.findByRole('button', { name: 'Some checks were not successful' }));

    expect(screen.getByText('This branch has conflicts that must be resolved')).toBeVisible();
  });

  it('should offer to try again after a load failure and show the checks when the retry works', async () => {
    let calls = 0;
    installTauriMocks({
      fetch_pr_checks: () => {
        calls += 1;
        if (calls === 1) {
          throw { kind: 'other', message: 'boom' };
        }
        return mixed;
      },
    });
    render(<PrChecks shown threadId="t1" updatedAt={UPDATED_AT} checksUrl={CHECKS_URL} onPullRequestError={onPullRequestError} onHeadCommit={() => undefined} onStack={() => undefined} onConversationOutdated={() => undefined} statedAbove={[]} />);

    expect(await screen.findByText("Couldn't load PR checks.")).toBeVisible();
    await userEvent.click(screen.getAllByRole('button', { name: 'Try again' })[0]);

    expect(await screen.findByText('Some checks were not successful')).toBeVisible();
  });

  describe('when the checks fail to load', () => {
    // A reset already past retries at once and swaps the message for the loading state mid-test, so it stays ahead of the real clock.
    const resumeAt = new Date(Date.now() + 60 * 60_000).toISOString();
    const cases: { name: string; error: ConversationError; title: string; action: 'Try again' | 'Open on GitHub' | null }[] = [
      { name: 'offline', error: { kind: 'offline' }, title: "PR checks aren't loaded yet.", action: null },
      { name: 'other', error: { kind: 'other', message: 'GitHub rejected the token' }, title: TITLE, action: 'Try again' },
    ];

    beforeEach(() => {
      useSessionStore.setState({ session: null });
      useSyncStore.setState({ syncStatus: null });
      setAnnouncer(null);
    });

    it.each(cases)('should show the $name failure in the section with $action', async ({ error, title, action }) => {
      installTauriMocks({
        fetch_pr_checks: () => {
          throw error;
        },
      });
      render(<PrChecks shown threadId="t1" updatedAt={UPDATED_AT} checksUrl={CHECKS_URL} onPullRequestError={onPullRequestError} onHeadCommit={() => undefined} onStack={() => undefined} onConversationOutdated={() => undefined} statedAbove={[]} />);

      const section = await screen.findByRole('region', { name: 'PR checks' });
      expect(await within(section).findByText(title)).toBeVisible();
      expect(within(section).queryAllByRole('button', { name: 'Try again' }).length > 0).toBe(action === 'Try again');
      expect(within(section).queryAllByRole('button', { name: 'Open on GitHub' }).length > 0).toBe(action === 'Open on GitHub');
    });

    it('should offer no Try again while a rate-limit retry is scheduled', async () => {
      installTauriMocks({
        fetch_pr_checks: () => {
          throw { kind: 'rateLimited', resumeAt };
        },
      });
      render(<PrChecks shown threadId="t1" updatedAt={UPDATED_AT} checksUrl={CHECKS_URL} onPullRequestError={onPullRequestError} onHeadCommit={() => undefined} onStack={() => undefined} onConversationOutdated={() => undefined} statedAbove={[]} />);

      const section = await screen.findByRole('region', { name: 'PR checks' });
      expect(await within(section).findByText(TITLE)).toBeVisible();
      expect(within(section).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    });

    it.each<ConversationError>([{ kind: 'forbidden' }, { kind: 'notFound' }, { kind: 'restricted', org: 'acme' }])('should hand a $kind failure to the pane and leave no section', async (error) => {
      installTauriMocks({
        fetch_pr_checks: () => {
          throw error;
        },
      });
      render(<PrChecks shown threadId="t1" updatedAt={UPDATED_AT} checksUrl={CHECKS_URL} onPullRequestError={onPullRequestError} onHeadCommit={() => undefined} onStack={() => undefined} onConversationOutdated={() => undefined} statedAbove={[]} />);

      await waitFor(() => expect(onPullRequestError).toHaveBeenCalledWith(error));
      expect(screen.queryByRole('region', { name: 'PR checks' })).not.toBeInTheDocument();
      expect(screen.queryByText('PR checks')).not.toBeInTheDocument();
      expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
    });

    it('should clear the pane error when the thread changes', async () => {
      installTauriMocks({
        fetch_pr_checks: (args: { threadId: string }) => {
          if (args.threadId === 't1') {
            throw { kind: 'forbidden' };
          }
          return mixed;
        },
      });
      const { rerender } = render(
        <PrChecks shown threadId="t1" updatedAt={UPDATED_AT} checksUrl={CHECKS_URL} onPullRequestError={onPullRequestError} onHeadCommit={() => undefined} onStack={() => undefined} onConversationOutdated={() => undefined} statedAbove={[]} />
      );
      await waitFor(() => expect(onPullRequestError).toHaveBeenCalledWith({ kind: 'forbidden' }));
      expect(onPullRequestError).not.toHaveBeenCalledWith(null);

      rerender(<PrChecks shown threadId="t2" updatedAt={UPDATED_AT} checksUrl={CHECKS_URL} onPullRequestError={onPullRequestError} onHeadCommit={() => undefined} onStack={() => undefined} onConversationOutdated={() => undefined} statedAbove={[]} />);

      expect(await screen.findByText('Some checks were not successful')).toBeVisible();
      expect(onPullRequestError).toHaveBeenLastCalledWith(null);
    });

    it('should retry a server error on its own with no button, then offer Open on GitHub', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
      try {
        let calls = 0;
        const openLink = vi.fn();
        installTauriMocks({
          open_link: openLink,
          fetch_pr_checks: () => {
            calls += 1;
            throw { kind: 'serverError' };
          },
        });
        render(<PrChecks shown threadId="t1" updatedAt={UPDATED_AT} checksUrl={CHECKS_URL} onPullRequestError={onPullRequestError} onHeadCommit={() => undefined} onStack={() => undefined} onConversationOutdated={() => undefined} statedAbove={[]} />);
        const section = await screen.findByRole('region', { name: 'PR checks' });

        // Each automatic retry is scheduled only after the one before it fails, so time moves on once per retry.
        for (const seconds of [15, 30, 60, 120, 240, 300]) {
          expect(await within(section).findByText('GitHub had a problem. GitThreads will try again in a moment.')).toBeVisible();
          expect(within(section).queryByRole('button')).not.toBeInTheDocument();
          await act(() => vi.advanceTimersByTimeAsync(seconds * 1000 + 50));
        }

        await waitFor(() => expect(calls).toBe(7));
        expect(await within(section).findByText('GitHub is still having problems.')).toBeVisible();
        await userEvent.click(within(section).getAllByRole('button', { name: 'Open on GitHub' })[0]);
        expect(openLink).toHaveBeenCalledWith({ url: CHECKS_URL });
      } finally {
        vi.useRealTimers();
        vi.restoreAllMocks();
      }
    });

    it('should show only the title when a banner above gives the same reason', async () => {
      const error: ConversationError = { kind: 'rateLimited', resumeAt };
      installTauriMocks({
        fetch_pr_checks: () => {
          throw error;
        },
      });
      render(
        <PrChecks shown threadId="t1" updatedAt={UPDATED_AT} checksUrl={CHECKS_URL} onPullRequestError={onPullRequestError} onHeadCommit={() => undefined} onStack={() => undefined} onConversationOutdated={() => undefined} statedAbove={[error]} />
      );

      const section = await screen.findByRole('region', { name: 'PR checks' });
      expect(await within(section).findByText(TITLE)).toBeVisible();
      expect(within(section).queryByText(/rate limit/)).not.toBeInTheDocument();
    });

    it('should keep focus in the section on Try again, and move it to the message when the retry fails', async () => {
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
      render(<PrChecks shown threadId="t1" updatedAt={UPDATED_AT} checksUrl={CHECKS_URL} onPullRequestError={onPullRequestError} onHeadCommit={() => undefined} onStack={() => undefined} onConversationOutdated={() => undefined} statedAbove={[]} />);
      const section = await screen.findByRole('region', { name: 'PR checks' });
      await within(section).findByText(TITLE);
      expect(section).not.toHaveFocus();

      await userEvent.click(within(section).getAllByRole('button', { name: 'Try again' })[0]);
      expect(section).toHaveFocus();

      await act(async () => rejectRetry({ kind: 'other', message: 'boom again' }));
      await within(section).findByText('boom again.');
      expect(section).not.toHaveFocus();
      const message = screen.getByRole('region', { name: "Couldn't load PR checks." });
      expect(message).toHaveFocus();
      expect(message).toHaveTextContent('boom again.');
    });

    it('should announce a failure on first load once, and not announce a failed retry', async () => {
      const messages: string[] = [];
      setAnnouncer((message) => messages.push(message));
      installTauriMocks({
        fetch_pr_checks: () => {
          throw { kind: 'other', message: 'boom' };
        },
      });
      render(<PrChecks shown threadId="t1" updatedAt={UPDATED_AT} checksUrl={CHECKS_URL} onPullRequestError={onPullRequestError} onHeadCommit={() => undefined} onStack={() => undefined} onConversationOutdated={() => undefined} statedAbove={[]} />);
      await userEvent.click((await screen.findAllByRole('button', { name: 'Try again' }))[0]);
      await screen.findAllByRole('button', { name: 'Try again' });

      expect(messages).toEqual(["Couldn't load PR checks. boom."]);
    });
  });

  it('should link to all checks when GitHub has more than the first page', async () => {
    installTauriMocks({ fetch_pr_checks: () => checks({ checks: [check()], totalCount: 130 }) });
    render(<PrChecks shown threadId="t1" updatedAt={UPDATED_AT} checksUrl={CHECKS_URL} onPullRequestError={onPullRequestError} onHeadCommit={() => undefined} onStack={() => undefined} onConversationOutdated={() => undefined} statedAbove={[]} />);

    const section = await screen.findByRole('region', { name: 'PR checks' });
    expect(await within(section).findByText(/Showing 1 of 130 checks\./)).toBeVisible();
    expect(within(section).getByRole('link', { name: 'See all checks on GitHub' })).toHaveAttribute('href', 'https://github.com/acme/frontend/pull/42/checks');
  });

  it('should hold a refetch while the window is hidden and send one when it shows', async () => {
    const fetch = vi.fn(() => mixed);
    installTauriMocks({ fetch_pr_checks: fetch });
    const at = (updatedAt: string) => (
      <PrChecks shown threadId="t1" updatedAt={updatedAt} checksUrl={CHECKS_URL} onPullRequestError={onPullRequestError} onHeadCommit={() => undefined} onStack={() => undefined} onConversationOutdated={() => undefined} statedAbove={[]} />
    );
    const { rerender } = render(at(UPDATED_AT));
    await screen.findByText('Some checks were not successful');

    act(() => useWindowVisibilityStore.setState({ hidden: true }));
    rerender(at('2026-06-01T00:01:00Z'));
    rerender(at('2026-06-01T00:02:00Z'));
    await new Promise((done) => setTimeout(done, 20));
    expect(fetch).toHaveBeenCalledTimes(1);

    act(() => useWindowVisibilityStore.setState({ hidden: false }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await new Promise((done) => setTimeout(done, 20));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('should show nothing for a finished pull request but still report its head commit', async () => {
    const onHeadCommit = vi.fn();
    installTauriMocks({ fetch_pr_checks: () => mixed });
    render(
      <PrChecks
        shown={false}
        threadId="t1"
        updatedAt={UPDATED_AT}
        checksUrl={CHECKS_URL}
        changedSince="2026-05-01T00:00:00Z"
        onPullRequestError={onPullRequestError}
        onHeadCommit={onHeadCommit}
        onStack={() => undefined}
        onConversationOutdated={() => undefined}
        statedAbove={[]}
      />
    );

    await waitFor(() => expect(onHeadCommit).toHaveBeenCalledWith({ oid: mixed.headRefOid, state: 'failure' }));
    expect(screen.queryByRole('region', { name: 'PR checks' })).not.toBeInTheDocument();
  });

  it('should drop the changed divider when a refetch fails', async () => {
    const fetch = vi
      .fn<() => Promise<PullRequestChecks>>()
      .mockResolvedValueOnce(checks({ checks: [check({ completedAt: '2026-06-01T13:00:00Z' })] }))
      .mockRejectedValue({ kind: 'other', message: 'boom' } satisfies ConversationError);
    installTauriMocks({ fetch_pr_checks: fetch });
    const at = (updatedAt: string) => (
      <PrChecks
        shown
        threadId="t1"
        updatedAt={updatedAt}
        checksUrl={CHECKS_URL}
        changedSince="2026-06-01T12:00:00Z"
        onPullRequestError={onPullRequestError}
        onHeadCommit={() => undefined}
        onStack={() => undefined}
        onConversationOutdated={() => undefined}
        statedAbove={[]}
      />
    );
    const { rerender } = render(at(UPDATED_AT));
    await screen.findByRole('separator', { name: 'PR checks changed since you last read' });

    rerender(at('2026-06-01T00:01:00Z'));

    expect(await screen.findByText(TITLE)).toBeVisible();
    expect(screen.queryByRole('separator')).not.toBeInTheDocument();
  });
});
