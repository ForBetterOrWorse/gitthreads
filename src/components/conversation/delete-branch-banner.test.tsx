import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeleteBranchError } from '../../ipc/bindings/DeleteBranchError';
import { useViewStore } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { LiveRegion } from '../live-region/live-region';
import { makeConversation } from './conversation-fixtures';
import { DeleteBranchBanner } from './delete-branch-banner';

const merged = makeConversation({
  state: 'merged',
  branch: { name: 'fix/flaky-test', refId: 'REF_1', repoNameWithOwner: 'acme/frontend' },
});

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
    useViewStore.setState({ linkFailure: null });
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

  it('should show the reason and a link that opens the pull request when deleting fails', async () => {
    const user = userEvent.setup();
    const reason = 'Resource not accessible by personal access token';
    const failure: DeleteBranchError = { failure: { kind: 'githubDenied', message: reason }, pullRequestUrl: 'https://github.com/acme/frontend/pull/42' };
    const openLink = vi.fn();
    installTauriMocks({ delete_branch: () => Promise.reject(failure), open_link: openLink });
    renderBanner();

    await user.click(screen.getAllByRole('button', { name: 'Delete branch fix/flaky-test' })[0]);

    expect(await screen.findByText(reason)).toBeInTheDocument();
    const region = screen.getByRole('region', { name: "Couldn't delete the branch." });
    expect(region).toHaveFocus();
    expect(region).toHaveAccessibleDescription(reason);
    expect(screen.getAllByRole('button', { name: 'Delete branch' })[0]).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'View pull request on GitHub' })[0]);
    expect(openLink).toHaveBeenCalledExactlyOnceWith({ url: failure.pullRequestUrl });
  });

  it('should offer the pull request link to copy when it cannot open', async () => {
    const user = userEvent.setup();
    const failure: DeleteBranchError = { failure: { kind: 'refused', reason: 'The branch no longer exists.' }, pullRequestUrl: 'https://github.com/acme/frontend/pull/42' };
    installTauriMocks({ delete_branch: () => Promise.reject(failure), open_link: () => Promise.reject('no browser') });
    renderBanner();
    await user.click(screen.getAllByRole('button', { name: 'Delete branch fix/flaky-test' })[0]);

    await user.click((await screen.findAllByRole('button', { name: 'View pull request on GitHub' }))[0]);

    await vi.waitFor(() => expect(useViewStore.getState().linkFailure).toEqual({ address: failure.pullRequestUrl }));
  });

  it('should fall back to a generic reason and the conversation link for an unexpected failure', async () => {
    const user = userEvent.setup();
    const openLink = vi.fn();
    installTauriMocks({ delete_branch: () => Promise.reject('boom'), open_link: openLink });
    renderBanner();

    await user.click(screen.getAllByRole('button', { name: 'Delete branch fix/flaky-test' })[0]);
    await user.click((await screen.findAllByRole('button', { name: 'View pull request on GitHub' }))[0]);

    expect(screen.getByText('Something went wrong. Try again later.')).toBeInTheDocument();
    expect(openLink).toHaveBeenCalledExactlyOnceWith({ url: 'https://github.com/acme/frontend/pull/42' });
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
});
