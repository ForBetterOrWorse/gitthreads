import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { installTauriMocks } from '../../test/tauri-mocks';
import { LiveRegion } from '../live-region/live-region';
import { SignOutDialog } from './sign-out-dialog';

const SENDING = 'Sending your recent changes to GitHub before signing out.';
const UNSENT = "Couldn't send some changes to GitHub. If you sign out now, GitHub won't get them.";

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
    installTauriMocks({ send_queued_actions: () => ({ remaining: 0 }), sign_out: signOut });
    renderDialog();

    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
  });

  it('should offer Try again and Sign out anyway after a timeout, and wait again on Try again', async () => {
    const user = userEvent.setup();
    const send = vi
      .fn()
      .mockReturnValueOnce({ remaining: 2 })
      .mockReturnValueOnce(new Promise(() => {}));
    const signOut = vi.fn();
    installTauriMocks({ send_queued_actions: send, sign_out: signOut });
    renderDialog();

    expect(await screen.findAllByText(UNSENT)).not.toHaveLength(0);
    await expectAnnounced(UNSENT);
    await user.click(screen.getByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send).toHaveBeenLastCalledWith({ timeoutMs: 10000 });
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(signOut).not.toHaveBeenCalled();
  });

  it('should sign out on Sign out anyway', async () => {
    const user = userEvent.setup();
    const signOut = vi.fn();
    installTauriMocks({ send_queued_actions: () => ({ remaining: 1 }), sign_out: signOut });
    renderDialog();

    await user.click(await screen.findByRole('button', { name: 'Sign out anyway' }));

    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
  });

  it('should close on Cancel and not sign out when the send resolves later', async () => {
    const user = userEvent.setup();
    let finish: (value: { remaining: number }) => void = () => {};
    const signOut = vi.fn();
    installTauriMocks({ send_queued_actions: () => new Promise((resolve) => (finish = resolve)), sign_out: signOut });
    const onClose = vi.fn();
    const { unmount } = render(<SignOutDialog onClose={onClose} />);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    unmount();
    finish({ remaining: 0 });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(signOut).not.toHaveBeenCalled();
  });

  it('should close on Escape', async () => {
    const user = userEvent.setup();
    installTauriMocks({ send_queued_actions: () => ({ remaining: 1 }), sign_out: vi.fn() });
    const { onClose } = renderDialog();
    await screen.findByRole('button', { name: 'Try again' });

    await user.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
