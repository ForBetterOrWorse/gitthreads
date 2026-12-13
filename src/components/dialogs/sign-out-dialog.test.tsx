import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UnsentCause } from '../../ipc/bindings/UnsentCause';
import { useSyncStore } from '../../store/sync-store';
import { formatTime } from '../app-shell/format-time';
import { installTauriMocks } from '../../test/tauri-mocks';
import { LiveRegion } from '../live-region/live-region';
import { SignOutDialog } from './sign-out-dialog';

const SENDING = 'Sending your recent changes to GitHub before signing out.';
const TROUBLE = "Couldn't send some changes to GitHub.";
const SIGN_IN = "Couldn't read your GitHub sign-in. Press Try again, then choose Always Allow when macOS asks.";
const OFFLINE = "Can't send your recent changes while you're offline.";
const CONSEQUENCE = 'If you sign out now, your unsent changes will be lost.';

function unsent(cause: UnsentCause) {
  return { remaining: 2, cause };
}

function tryAgain() {
  return screen.getByRole('button', { name: 'Try again' });
}

function expectAnnounced(text: string) {
  return waitFor(() => expect(screen.getAllByText(text).some((node) => node.getAttribute('aria-live') === 'polite')).toBe(true));
}

function renderDialog() {
  const onClose = vi.fn();
  render(
    <>
      <LiveRegion />
      <SignOutDialog onClose={onClose} />
    </>
  );
  return { onClose };
}

describe('SignOutDialog', () => {
  beforeEach(() => {
    useSyncStore.setState({ syncStatus: null, rateLimitResumeAt: null, rateLimitWaiters: new Map() });
  });

  it('should show the sending state, announce it, and focus Cancel', async () => {
    installTauriMocks({ send_queued_actions: () => new Promise(() => {}), sign_out: vi.fn() });
    renderDialog();

    expect(screen.getByRole('dialog', { name: 'Sign out' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await expectAnnounced(SENDING);
    expect(screen.getAllByText(SENDING).length).toBeGreaterThan(0);
  });

  it('should sign out without another click when the queue empties', async () => {
    const signOut = vi.fn();
    installTauriMocks({ send_queued_actions: () => ({ remaining: 0, cause: null }), sign_out: signOut });
    renderDialog();

    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
  });

  it('should offer Try again and Sign out anyway after a timeout, and wait again on Try again', async () => {
    const user = userEvent.setup();
    const send = vi
      .fn()
      .mockReturnValueOnce(unsent('githubTrouble'))
      .mockReturnValueOnce(new Promise(() => {}));
    const signOut = vi.fn();
    installTauriMocks({ send_queued_actions: send, sign_out: signOut });
    renderDialog();

    expect(await screen.findAllByText(TROUBLE)).not.toHaveLength(0);
    await expectAnnounced(`${TROUBLE} ${CONSEQUENCE}`);
    await user.click(tryAgain());

    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send).toHaveBeenLastCalledWith({ timeoutMs: 10000 });
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(signOut).not.toHaveBeenCalled();
  });

  it('should sign out on Sign out anyway', async () => {
    const user = userEvent.setup();
    const signOut = vi.fn();
    installTauriMocks({ send_queued_actions: () => unsent('githubTrouble'), sign_out: signOut });
    renderDialog();

    await user.click(await screen.findByRole('button', { name: 'Sign out anyway' }));

    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
  });

  it('should close on Cancel and not sign out when the send resolves later', async () => {
    const user = userEvent.setup();
    let finish: (value: { remaining: number; cause: null }) => void = () => {};
    const signOut = vi.fn();
    installTauriMocks({ send_queued_actions: () => new Promise((resolve) => (finish = resolve)), sign_out: signOut });
    const onClose = vi.fn();
    const { unmount } = render(<SignOutDialog onClose={onClose} />);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    unmount();
    finish({ remaining: 0, cause: null });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(signOut).not.toHaveBeenCalled();
  });

  it('should close on Escape', async () => {
    const user = userEvent.setup();
    installTauriMocks({ send_queued_actions: () => unsent('githubTrouble'), sign_out: vi.fn() });
    const { onClose } = renderDialog();
    await screen.findByRole('button', { name: 'Try again' });

    await user.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  describe('when changes are left', () => {
    it.each([
      ['githubTrouble', TROUBLE],
      ['signIn', SIGN_IN],
      ['offline', OFFLINE],
    ] as const)('should say why in a warning banner, then what signing out costs, for %s', async (cause, line) => {
      installTauriMocks({ send_queued_actions: () => unsent(cause), sign_out: vi.fn() });
      renderDialog();

      const banner = await screen.findByRole('region');
      expect(within(banner).getByText(line)).toBeInTheDocument();
      expect(within(banner).getByText(CONSEQUENCE)).toBeInTheDocument();
      await expectAnnounced(`${line} ${CONSEQUENCE}`);
    });

    it('should name the rate limit time the app banner shows', async () => {
      const resumeAt = new Date(Date.now() + 3_600_000).toISOString();
      useSyncStore.setState({ rateLimitResumeAt: resumeAt });
      installTauriMocks({ send_queued_actions: () => unsent('rateLimited'), sign_out: vi.fn() });
      renderDialog();

      const banner = await screen.findByRole('region');
      expect(banner).toHaveTextContent(`Can't send your recent changes while GitHub's rate limit is reached. You can send them after ${formatTime(resumeAt)}.`);
      expect(banner).toHaveTextContent(CONSEQUENCE);
    });

    it('should draw Try again as a default button and Sign out anyway as a danger button', async () => {
      installTauriMocks({ send_queued_actions: () => unsent('githubTrouble'), sign_out: vi.fn() });
      renderDialog();

      await screen.findByRole('region');
      expect(tryAgain()).toHaveAttribute('data-variant', 'default');
      expect(screen.getByRole('button', { name: 'Sign out anyway' })).toHaveAttribute('data-variant', 'danger');
    });

    it.each(['githubTrouble', 'signIn'] as const)('should let Try again work at once for %s', async (cause) => {
      const user = userEvent.setup();
      const send = vi
        .fn()
        .mockReturnValueOnce(unsent(cause))
        .mockReturnValueOnce(new Promise(() => {}));
      installTauriMocks({ send_queued_actions: send, sign_out: vi.fn() });
      renderDialog();
      await screen.findByRole('region');

      expect(tryAgain()).toHaveAttribute('aria-disabled', 'false');
      await user.click(tryAgain());

      await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    });

    it('should keep Try again unavailable while offline and usable once back online', async () => {
      const user = userEvent.setup();
      useSyncStore.setState({ syncStatus: { state: 'offline', lastUpdatedAt: null } });
      const send = vi
        .fn()
        .mockReturnValueOnce(unsent('offline'))
        .mockReturnValueOnce(new Promise(() => {}));
      installTauriMocks({ send_queued_actions: send, sign_out: vi.fn() });
      renderDialog();
      const banner = await screen.findByRole('region');

      expect(tryAgain()).toHaveAttribute('aria-disabled', 'true');
      expect(tryAgain()).toHaveAttribute('aria-describedby', banner.id);
      await user.click(tryAgain());
      expect(send).toHaveBeenCalledTimes(1);

      act(() => useSyncStore.setState({ syncStatus: { state: 'idle', lastUpdatedAt: null } }));
      expect(tryAgain()).toHaveAttribute('aria-disabled', 'false');
      await user.click(tryAgain());
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    });

    it('should keep Try again unavailable until the rate limit resets, then usable', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        useSyncStore.setState({ rateLimitResumeAt: new Date(Date.now() + 60_000).toISOString() });
        installTauriMocks({ send_queued_actions: () => unsent('rateLimited'), sign_out: vi.fn() });
        renderDialog();
        await screen.findByRole('region');
        expect(tryAgain()).toHaveAttribute('aria-disabled', 'true');

        await act(async () => {
          vi.advanceTimersByTime(61_000);
        });

        expect(tryAgain()).toHaveAttribute('aria-disabled', 'false');
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
