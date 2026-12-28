import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationError } from '../../ipc/bindings/ConversationError';
import type { DeleteBranchError } from '../../ipc/bindings/DeleteBranchError';
import type { DeleteBranchFailure } from '../../ipc/bindings/DeleteBranchFailure';
import { readBudget } from '../../hooks/retry-budget';
import { useSyncStore } from '../../store/sync-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { LiveRegion } from '../live-region/live-region';
import { makeConversation } from './conversation-fixtures';
import { DeleteBranchBanner } from './delete-branch-banner';

const merged = makeConversation({
  state: 'merged',
  branch: { name: 'fix/flaky-test', refId: 'REF_1', repoNameWithOwner: 'acme/frontend' },
});

function failureOf(failure: DeleteBranchFailure): DeleteBranchError {
  return { failure, pullRequestUrl: 'https://github.com/acme/frontend/pull/42' };
}

function renderBanner(overrides: { conversation?: typeof merged | null; unavailableReason?: string | null } = {}) {
  const { conversation = merged, unavailableReason = null } = overrides;
  return render(
    <>
      <DeleteBranchBanner threadId="t1" conversation={conversation} unavailableReason={unavailableReason} />
      <LiveRegion />
    </>
  );
}

describe('DeleteBranchBanner', () => {
  beforeEach(() => {
    useSyncStore.setState({ syncStatus: null });
  });

  it('should render nothing when the conversation has no branch', () => {
    const { container } = render(<DeleteBranchBanner threadId="t1" conversation={makeConversation({ state: 'merged' })} unavailableReason={null} />);

    expect(container).toBeEmptyDOMElement();
  });

  it('should render nothing before the conversation loads', () => {
    const { container } = render(<DeleteBranchBanner threadId="t1" conversation={null} unavailableReason={null} />);

    expect(container).toBeEmptyDOMElement();
  });

  it('should delete at once without asking, move focus to the Deleted status, and keep it', async () => {
    const user = userEvent.setup();
    const command = vi.fn();
    installTauriMocks({ delete_branch: command });
    renderBanner();

    await user.click(screen.getAllByRole('button', { name: 'Delete branch fix/flaky-test' })[0]);

    expect(await screen.findByText(/was deleted/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('region', { name: 'Deleted branch fix/flaky-test' })).toHaveFocus());
    expect(screen.queryByRole('button', { name: /Delete branch/ })).not.toBeInTheDocument();
    expect(command).toHaveBeenCalledExactlyOnceWith({ threadId: 't1' });
  });

  it('should warn about unmerged commits on a pull request closed without merging, and never call the branch safe to delete', () => {
    renderBanner({ conversation: { ...merged, state: 'closed' } });

    expect(screen.getByRole('button', { name: 'Delete branch fix/flaky-test' })).toBeInTheDocument();
    expect(screen.getByText(/has unmerged commits/)).toBeInTheDocument();
    expect(screen.queryByText(/safely deleted/)).not.toBeInTheDocument();
  });

  it('should show the reason and a link that opens the pull request when deleting fails', async () => {
    const user = userEvent.setup();
    const reason = 'Resource not accessible by personal access token';
    const failure: DeleteBranchError = { failure: { kind: 'refused', reason: { kind: 'githubDenied', message: reason } }, pullRequestUrl: 'https://github.com/acme/frontend/pull/42' };
    const openLink = vi.fn();
    installTauriMocks({ delete_branch: () => Promise.reject(failure), open_link: openLink });
    renderBanner();

    await user.click(screen.getAllByRole('button', { name: 'Delete branch fix/flaky-test' })[0]);

    expect(await screen.findByText(reason)).toBeInTheDocument();
    const region = screen.getByRole('region', { name: "Couldn't delete the branch." });
    expect(region).toHaveFocus();
    expect(region).toHaveAccessibleDescription(reason);
    expect(screen.queryByRole('button', { name: 'Delete branch' })).not.toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Open on GitHub' })[0]);
    expect(openLink).toHaveBeenCalledExactlyOnceWith({ url: failure.pullRequestUrl });
  });

  it('should name the organization that blocks the app, with Open on GitHub and no retry', async () => {
    const user = userEvent.setup();
    installTauriMocks({ delete_branch: () => Promise.reject(failureOf({ kind: 'refused', reason: { kind: 'orgBlocked', org: 'acme-org' } })) });
    renderBanner();

    await user.click(screen.getAllByRole('button', { name: 'Delete branch fix/flaky-test' })[0]);

    const region = await screen.findByRole('region', { name: "Couldn't delete the branch." });
    expect(region).toHaveAccessibleDescription("acme-org hasn't approved GitThreads. You can delete the branch on GitHub.");
    expect(within(region).getByRole('button', { name: 'Open on GitHub' })).toBeInTheDocument();
    expect(within(region).queryByRole('button', { name: 'Delete branch' })).not.toBeInTheDocument();
  });

  it('should offer Delete branch again after an unknown failure, and delete on the second try', async () => {
    const user = userEvent.setup();
    const command = vi
      .fn()
      .mockRejectedValueOnce(failureOf({ kind: 'request', error: { kind: 'other', message: 'GitHub is having trouble.' } }))
      .mockResolvedValueOnce(undefined);
    installTauriMocks({ delete_branch: command });
    renderBanner();
    await user.click(screen.getAllByRole('button', { name: 'Delete branch fix/flaky-test' })[0]);

    await user.click((await screen.findAllByRole('button', { name: 'Delete branch' }))[0]);

    expect(await screen.findByText(/was deleted/)).toBeInTheDocument();
    expect(command).toHaveBeenCalledTimes(2);
  });

  it('should show no failure box when the session ended', async () => {
    const user = userEvent.setup();
    const command = vi.fn().mockRejectedValue(failureOf({ kind: 'request', error: { kind: 'sessionEnded' } }));
    installTauriMocks({ delete_branch: command });
    renderBanner();

    await user.click(screen.getAllByRole('button', { name: 'Delete branch fix/flaky-test' })[0]);

    await vi.waitFor(() => expect(command).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole('region', { name: "Couldn't delete the branch." })).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Delete branch fix/flaky-test' })[0]).toBeInTheDocument();
  });

  describe('when a retry cannot help yet', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    async function failWith(error: ConversationError) {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: new Date('2026-06-01T12:00:00Z') });
      const command = vi.fn(() => Promise.reject(failureOf({ kind: 'request', error })));
      installTauriMocks({ delete_branch: command });
      renderBanner();
      fireEvent.click(screen.getAllByRole('button', { name: 'Delete branch fix/flaky-test' })[0]);
      await act(async () => {
        await Promise.resolve();
      });
      const region = screen.getByRole('region', { name: "Couldn't delete the branch." });
      const button = within(region).getByRole('button', { name: 'Delete branch' });
      // A disabled Delete branch must not send the request again.
      fireEvent.click(button);
      expect(command).toHaveBeenCalledTimes(1);
      return button;
    }

    it('should keep Delete branch disabled, with the reason as its description, until the rate limit resets', async () => {
      const button = await failWith({ kind: 'rateLimited', resumeAt: '2026-06-01T12:02:00Z' });
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveAccessibleDescription(/rate limit/);

      act(() => {
        vi.advanceTimersByTime(119_000);
      });
      expect(button).toHaveAttribute('aria-disabled', 'true');

      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(button).not.toHaveAttribute('aria-disabled', 'true');
    });

    it('should keep Delete branch disabled, with the reason as its description, until the app is back online', async () => {
      useSyncStore.setState({ syncStatus: { state: 'offline', lastUpdatedAt: null, firstSyncLeft: null } });
      const button = await failWith({ kind: 'offline' });
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveAccessibleDescription(/once GitThreads reconnects/);

      act(() => useSyncStore.setState({ syncStatus: { state: 'idle', lastUpdatedAt: null, firstSyncLeft: null } }));

      expect(button).not.toHaveAttribute('aria-disabled', 'true');
    });
  });

  describe('after server errors', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: new Date('2026-06-01T12:00:00Z') });
      vi.spyOn(Math, 'random').mockReturnValue(0.5);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      vi.useRealTimers();
    });

    async function press(name: string | RegExp) {
      fireEvent.click(screen.getAllByRole('button', { name })[0]);
      await act(async () => {
        await Promise.resolve();
      });
    }

    function failureRegion() {
      return screen.getByRole('region', { name: "Couldn't delete the branch." });
    }

    it('should keep Delete branch disabled until 15 seconds after a server error', async () => {
      const command = vi.fn(() => Promise.reject(failureOf({ kind: 'request', error: { kind: 'serverError' } })));
      installTauriMocks({ delete_branch: command });
      renderBanner();
      await press('Delete branch fix/flaky-test');
      const button = within(failureRegion()).getByRole('button', { name: 'Delete branch' });

      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveAccessibleDescription(/You can delete the branch at /);
      fireEvent.click(button);
      expect(command).toHaveBeenCalledTimes(1);

      act(() => {
        vi.advanceTimersByTime(14_000);
      });
      expect(button).toHaveAttribute('aria-disabled', 'true');

      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(button).not.toHaveAttribute('aria-disabled', 'true');
    });

    it('should leave only Open on GitHub after the third failure', async () => {
      const command = vi.fn(() => Promise.reject(failureOf({ kind: 'request', error: { kind: 'serverError' } })));
      installTauriMocks({ delete_branch: command });
      renderBanner();
      await press('Delete branch fix/flaky-test');
      act(() => {
        vi.advanceTimersByTime(15_000);
      });
      await press('Delete branch');
      act(() => {
        vi.advanceTimersByTime(30_000);
      });
      expect(within(failureRegion()).getByRole('button', { name: 'Delete branch' })).not.toHaveAttribute('aria-disabled', 'true');
      await press('Delete branch');

      expect(command).toHaveBeenCalledTimes(3);
      expect(within(failureRegion()).queryByRole('button', { name: 'Delete branch' })).not.toBeInTheDocument();
      expect(within(failureRegion()).getByRole('button', { name: 'Open on GitHub' })).toBeInTheDocument();
    });
  });

  it('should block activation and show the reason while unavailable', async () => {
    const user = userEvent.setup();
    const command = vi.fn();
    installTauriMocks({ delete_branch: command });
    renderBanner({ unavailableReason: 'Unavailable offline' });
    const button = screen.getAllByRole('button', { name: 'Delete branch fix/flaky-test' })[0];

    await user.click(button);

    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    expect(button).toHaveAccessibleDescription('Unavailable offline');
    expect(command).not.toHaveBeenCalled();
  });

  it.each(['Unavailable offline', 'Unavailable until 3:42 PM'])('should leave both Delete branch buttons unavailable with the reason %s and spend no try', async (reason) => {
    const user = userEvent.setup();
    const command = vi.fn().mockRejectedValue(failureOf({ kind: 'request', error: { kind: 'other', message: 'GitHub is having trouble.' } }));
    installTauriMocks({ delete_branch: command });
    const view = renderBanner();
    await user.click(screen.getAllByRole('button', { name: 'Delete branch fix/flaky-test' })[0]);
    const region = await screen.findByRole('region', { name: "Couldn't delete the branch." });
    expect(command).toHaveBeenCalledTimes(1);
    const triesBefore = readBudget('deleteBranch', 't1', Date.now())?.failures;

    view.rerender(
      <>
        <DeleteBranchBanner threadId="t1" conversation={merged} unavailableReason={reason} />
        <LiveRegion />
      </>
    );
    const retry = within(region).getByRole('button', { name: 'Delete branch' });
    await user.click(retry);

    expect(retry).toHaveAttribute('aria-disabled', 'true');
    expect(retry).toHaveAccessibleDescription(reason);
    expect(command).toHaveBeenCalledTimes(1);
    expect(readBudget('deleteBranch', 't1', Date.now())?.failures).toBe(triesBefore);
  });
});
