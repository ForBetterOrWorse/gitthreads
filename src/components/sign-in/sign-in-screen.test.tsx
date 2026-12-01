import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../ipc/bindings/Session';
import { setAnnouncer } from '../live-region/announce';
import { useSessionStore } from '../../store/session-store';
import { emitMockEvent, installTauriMocks } from '../../test/tauri-mocks';
import { SignInScreen } from './sign-in-screen';

const signedOut: Session = { status: 'signedOut', account: null, authMethod: null, tokenExpiresAt: null, mockMode: true };

describe('SignInScreen', () => {
  beforeEach(() => {
    useSessionStore.setState({ session: signedOut });
  });

  it('should open on the GitHub sign-in and move to the token step from the personal access token link when signed out', async () => {
    const user = userEvent.setup();
    render(<SignInScreen />);

    expect(screen.getByRole('heading', { level: 1, name: 'GitThreads' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in with GitHub' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Personal access token')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Use a personal access token' }));

    expect(screen.getByRole('heading', { level: 2, name: 'Set up a personal access token' })).toBeInTheDocument();
    expect(screen.getByLabelText('Personal access token')).toBeInTheDocument();
    expect(screen.queryByText(/Your sign-in stopped working/)).not.toBeInTheDocument();
  });

  it('should show the expired sign-in banner on the GitHub sign-in, not the token step, when the sign-in is invalid', async () => {
    const user = userEvent.setup();
    useSessionStore.setState({ session: { ...signedOut, status: 'tokenInvalid' } });

    render(<SignInScreen />);
    expect(screen.getByText(/Your sign-in stopped working/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Use a personal access token' }));

    expect(screen.queryByText(/Your sign-in stopped working/)).not.toBeInTheDocument();
  });

  it('should show the refusal reason under the field when GitHub refuses the token', async () => {
    const user = userEvent.setup();
    installTauriMocks({
      sign_in: () => {
        throw { kind: 'notClassic' };
      },
    });
    render(<SignInScreen />);
    await user.click(screen.getByRole('button', { name: 'Use a personal access token' }));

    await user.type(screen.getByLabelText('Personal access token'), 'github_pat_mock');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByText(/Use a classic token instead/)).toBeInTheDocument();
  });

  it('should keep the refusal on screen while the next attempt is checked', async () => {
    const user = userEvent.setup();
    let calls = 0;
    installTauriMocks({
      sign_in: () => {
        calls += 1;
        if (calls === 1) {
          throw { kind: 'invalid' };
        }
        return new Promise<never>(() => undefined);
      },
    });
    render(<SignInScreen />);
    await user.click(screen.getByRole('button', { name: 'Use a personal access token' }));
    await user.type(screen.getByLabelText('Personal access token'), 'ghp_bad');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByText(/Couldn't sign in with this token/);

    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await vi.waitFor(() => expect(calls).toBe(2));
    expect(screen.getByText(/Couldn't sign in with this token/)).toBeInTheDocument();
  });

  it('should announce each failure above the button, including a repeat of the same reason', async () => {
    const user = userEvent.setup();
    const announcer = vi.fn();
    setAnnouncer(announcer);
    installTauriMocks({
      sign_in: () => {
        throw { kind: 'network', message: 'timed out' };
      },
    });
    render(<SignInScreen />);
    await user.click(screen.getByRole('button', { name: 'Use a personal access token' }));
    await user.type(screen.getByLabelText('Personal access token'), 'ghp_bad');

    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await vi.waitFor(() => expect(announcer).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await vi.waitFor(() => expect(announcer).toHaveBeenCalledTimes(2));
    expect(announcer).toHaveBeenLastCalledWith('timed out');
    setAnnouncer(null);
  });

  it('should return to the GitHub sign-in from the token step and cancel nothing', async () => {
    const user = userEvent.setup();
    installTauriMocks({});
    render(<SignInScreen />);
    await user.click(screen.getByRole('button', { name: 'Use a personal access token' }));

    await user.click(screen.getByRole('button', { name: 'Back' }));

    expect(screen.getByRole('button', { name: 'Sign in with GitHub' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Personal access token')).not.toBeInTheDocument();
  });

  it('should cancel a flow in progress when the user chooses Back on the code page', async () => {
    const user = userEvent.setup();
    const cancel = vi.fn();
    installTauriMocks({
      start_device_sign_in: () => ({ userCode: 'WDJB-MJHT', verificationUri: 'https://github.com/login/device', expiresAt: '2026-11-17T12:15:00Z' }),
      cancel_device_sign_in: cancel,
      open_link: () => undefined,
    });
    render(<SignInScreen />);
    await user.click(screen.getByRole('button', { name: 'Sign in with GitHub' }));
    await screen.findByTestId('device-code');

    await user.click(screen.getByRole('button', { name: 'Back' }));

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Sign in with GitHub' })).toBeInTheDocument();
    expect(screen.queryByTestId('device-code')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use a personal access token' })).toBeInTheDocument();
  });

  const refusal = 'That sign-in is for hubot. Sign in again as octocat, or sign out first to switch accounts.';
  const expiredSession: Session = { status: 'tokenInvalid', account: { id: 1, login: 'octocat', avatarUrl: 'https://example.test/a.png' }, authMethod: 'pat', tokenExpiresAt: null, mockMode: true };

  it("should show the refusal with a Sign out button that signs out when another account's token is used", async () => {
    const user = userEvent.setup();
    const signOut = vi.fn();
    useSessionStore.setState({ session: expiredSession });
    installTauriMocks({
      sign_in: () => {
        throw { kind: 'otherAccount', signedIn: 'octocat', attempted: 'hubot' };
      },
      sign_out: signOut,
    });
    render(<SignInScreen />);
    await user.click(screen.getByRole('button', { name: 'Use a personal access token' }));
    await user.type(screen.getByLabelText('Personal access token'), 'ghp_other');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByText(refusal)).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Sign out' })[0]);

    await vi.waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
  });

  it('should show the refusal with a Sign out button when the GitHub sign-in is for another account', async () => {
    const user = userEvent.setup();
    const signOut = vi.fn();
    useSessionStore.setState({ session: expiredSession });
    installTauriMocks({
      start_device_sign_in: () => ({ userCode: 'WDJB-MJHT', verificationUri: 'https://github.com/login/device', expiresAt: '2026-11-17T12:15:00Z' }),
      cancel_device_sign_in: () => undefined,
      sign_out: signOut,
    });
    render(<SignInScreen />);
    await user.click(screen.getByRole('button', { name: 'Sign in with GitHub' }));
    await screen.findByTestId('device-code');
    await act(async () => emitMockEvent('device-sign-in-failed', { reason: { kind: 'otherAccount', signedIn: 'octocat', attempted: 'hubot' } }));

    expect(await screen.findByText(refusal)).toBeInTheDocument();
    await user.click(screen.getAllByRole('button', { name: 'Sign out' })[0]);

    await vi.waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
  });
});
