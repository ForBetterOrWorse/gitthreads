import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../ipc/bindings/Session';
import type { SignInError } from '../../ipc/bindings/SignInError';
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

  it('should announce each GitHub failure when its banner shows, including a repeat of the same reason', async () => {
    const user = userEvent.setup();
    const announcer = vi.fn();
    setAnnouncer(announcer);
    installTauriMocks({
      sign_in: () => {
        throw { kind: 'serverError' };
      },
    });
    render(<SignInScreen />);
    await user.click(screen.getByRole('button', { name: 'Use a personal access token' }));
    await user.type(screen.getByLabelText('Personal access token'), 'ghp_bad');

    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await vi.waitFor(() => expect(announcer).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    await vi.waitFor(() => expect(announcer).toHaveBeenCalledTimes(2));
    expect(announcer).toHaveBeenLastCalledWith("Couldn't sign in. GitHub is having trouble. Try again in a few minutes.");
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

  it('should leave the token field alone and return to GitHub sign-in with the Back shortcut', async () => {
    const user = userEvent.setup();
    installTauriMocks({});
    render(<SignInScreen />);
    await user.click(screen.getByRole('button', { name: 'Use a personal access token' }));
    await user.type(screen.getByLabelText('Personal access token'), 'ghp_mock');

    await user.keyboard('{Alt>}{ArrowLeft}{/Alt}');
    expect(screen.getByLabelText('Personal access token')).toHaveValue('ghp_mock');
    await user.click(screen.getByRole('heading', { name: 'Set up a personal access token' }));
    await user.keyboard('{Alt>}{ArrowLeft}{/Alt}');

    expect(screen.getByRole('button', { name: 'Sign in with GitHub' })).toBeInTheDocument();
  });

  it('should cancel a device sign-in with the Back shortcut', async () => {
    const user = userEvent.setup();
    const cancel = vi.fn();
    installTauriMocks({
      start_device_sign_in: () => ({ userCode: 'WDJB-MJHT', verificationUri: 'https://github.com/login/device', expiresAt: '2026-11-17T12:15:00Z' }),
      cancel_device_sign_in: cancel,
    });
    render(<SignInScreen />);
    await user.click(screen.getByRole('button', { name: 'Sign in with GitHub' }));
    await screen.findByTestId('device-code');

    await user.keyboard('{Alt>}{ArrowLeft}{/Alt}');

    expect(cancel).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Sign in with GitHub' })).toBeInTheDocument();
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

  it('should ask an expired sign-in to keep read:project while Read project changes is on, and not after sign-out', async () => {
    const user = userEvent.setup();
    const readSetting = vi.fn(() => ({ enabled: true, turnedOffByApp: false, scopeStatus: 'granted' as const }));
    useSessionStore.setState({ session: expiredSession });
    installTauriMocks({ get_read_project_changes: readSetting });
    render(<SignInScreen />);
    await user.click(screen.getByRole('button', { name: 'Use a personal access token' }));

    expect(await screen.findByText('Keep only these four scopes selected:')).toBeInTheDocument();
    const reads = readSetting.mock.calls.length;
    act(() => useSessionStore.setState({ session: signedOut }));

    expect(screen.getByText('Keep only these three scopes selected:')).toBeInTheDocument();
    expect(readSetting).toHaveBeenCalledTimes(reads);
  });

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

  describe('failures about GitHub or the connection', () => {
    const OFFLINE = "Couldn't reach GitHub. Check your connection and try again.";
    const SERVER = "Couldn't sign in. GitHub is having trouble. Try again in a few minutes.";
    const RATE_LIMIT = "Can't sign in while GitHub's rate limit is reached. You can sign in after 3:42 PM.";
    const resumeAt = () => new Date(2026, 11, 13, 15, 42).toISOString();

    afterEach(() => {
      vi.useRealTimers();
    });

    /** The message as shown, without the live region's copy. */
    function shown(text: string) {
      return screen.queryAllByText(text).filter((match) => match.getAttribute('aria-live') !== 'polite');
    }

    async function useToken(user: ReturnType<typeof userEvent.setup>) {
      await user.click(screen.getByRole('button', { name: 'Use a personal access token' }));
      await user.type(screen.getByLabelText('Personal access token'), 'ghp_mock');
    }

    it.each([
      ['offline', { kind: 'offline' }, "Can't reach GitHub", OFFLINE],
      ['server error', { kind: 'serverError' }, 'GitHub is having trouble', SERVER],
    ])('should show the %s failure of a token sign-in as a banner at the top, not by the field, and keep the button usable', async (_name, failure, title, text) => {
      const user = userEvent.setup();
      installTauriMocks({
        sign_in: () => {
          throw failure;
        },
      });
      render(<SignInScreen />);
      await useToken(user);

      await user.click(screen.getByRole('button', { name: 'Sign in' }));

      const banner = await screen.findByRole('region', { name: title });
      expect(within(banner).getByText(text)).toBeInTheDocument();
      expect(shown(text)).toHaveLength(1);
      expect(screen.getByLabelText('Personal access token')).not.toHaveAccessibleDescription(expect.stringContaining(text));
      expect(screen.getByRole('button', { name: 'Sign in' })).not.toHaveAttribute('aria-disabled', 'true');
    });

    it.each([
      ['offline', { kind: 'offline' }, OFFLINE],
      ['server error', { kind: 'serverError' }, SERVER],
    ])('should show the %s failure of the GitHub sign-in as a banner and keep its button usable', async (_name, failure, text) => {
      const user = userEvent.setup();
      installTauriMocks({
        start_device_sign_in: () => {
          throw failure;
        },
      });
      render(<SignInScreen />);

      await user.click(screen.getByRole('button', { name: 'Sign in with GitHub' }));

      expect(await screen.findByText(text)).toBeInTheDocument();
      expect(shown(text)).toHaveLength(1);
      expect(screen.getByRole('button', { name: 'Sign in with GitHub' })).not.toHaveAttribute('aria-disabled', 'true');
    });

    it('should keep the banner when the user switches between the two sign-in methods', async () => {
      const user = userEvent.setup();
      installTauriMocks({
        start_device_sign_in: () => {
          throw { kind: 'offline' };
        },
      });
      render(<SignInScreen />);
      await user.click(screen.getByRole('button', { name: 'Sign in with GitHub' }));
      await screen.findByText(OFFLINE);

      await user.click(screen.getByRole('button', { name: 'Use a personal access token' }));
      expect(shown(OFFLINE)).toHaveLength(1);
      await user.click(screen.getByRole('button', { name: 'Back' }));

      expect(shown(OFFLINE)).toHaveLength(1);
    });

    it('should show only the banner when a refused token is followed by a try that cannot reach GitHub', async () => {
      const user = userEvent.setup();
      let failure: SignInError = { kind: 'notClassic' };
      installTauriMocks({
        sign_in: () => {
          throw failure;
        },
      });
      render(<SignInScreen />);
      await user.click(screen.getByRole('button', { name: 'Use a personal access token' }));
      await user.type(screen.getByLabelText('Personal access token'), 'ghp_first');
      await user.click(screen.getByRole('button', { name: 'Sign in' }));
      await screen.findByText(/Use a classic token instead/);

      failure = { kind: 'offline' };
      await user.click(screen.getByRole('button', { name: 'Sign in' }));

      await waitFor(() => expect(shown(OFFLINE)).toHaveLength(1));
      expect(screen.queryByText(/Use a classic token instead/)).not.toBeInTheDocument();
    });

    it('should drop a refusal when the user goes back and returns to the token step', async () => {
      const user = userEvent.setup();
      installTauriMocks({
        sign_in: () => {
          throw { kind: 'notClassic' };
        },
      });
      render(<SignInScreen />);
      await user.click(screen.getByRole('button', { name: 'Use a personal access token' }));
      await user.type(screen.getByLabelText('Personal access token'), 'ghp_first');
      await user.click(screen.getByRole('button', { name: 'Sign in' }));
      await screen.findByText(/Use a classic token instead/);

      await user.click(screen.getByRole('button', { name: 'Back' }));
      await user.click(screen.getByRole('button', { name: 'Use a personal access token' }));

      expect(screen.getByLabelText('Personal access token')).toHaveValue('');
      expect(screen.queryByText(/Use a classic token instead/)).not.toBeInTheDocument();
    });

    it('should remove the banner when the next sign-in press starts', async () => {
      const user = userEvent.setup();
      let calls = 0;
      installTauriMocks({
        sign_in: () => {
          calls += 1;
          if (calls === 1) {
            throw { kind: 'serverError' };
          }
          return new Promise<never>(() => undefined);
        },
      });
      render(<SignInScreen />);
      await useToken(user);
      await user.click(screen.getByRole('button', { name: 'Sign in' }));
      await screen.findByText(SERVER);

      await user.click(screen.getByRole('button', { name: 'Sign in' }));

      await vi.waitFor(() => expect(calls).toBe(2));
      expect(shown(SERVER)).toHaveLength(0);
    });

    it('should show a rate limit of the token sign-in with its time, keep the button unavailable with a tooltip until the reset, then allow it', async () => {
      vi.useFakeTimers({ now: new Date(2026, 11, 13, 15, 41), toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      const signIn = vi.fn(() => {
        throw { kind: 'rateLimited', resumeAt: resumeAt() };
      });
      installTauriMocks({ sign_in: signIn });
      render(<SignInScreen />);
      fireEvent.click(screen.getByRole('button', { name: 'Use a personal access token' }));
      fireEvent.change(screen.getByLabelText('Personal access token'), { target: { value: 'ghp_mock' } });
      fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(within(screen.getByRole('region', { name: 'Rate limited' })).getByText(RATE_LIMIT)).toBeInTheDocument();
      expect(shown(RATE_LIMIT)).toHaveLength(1);
      const button = screen.getByRole('button', { name: 'Sign in' });
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveAccessibleDescription('Unavailable until 3:42 PM');
      fireEvent.click(button);
      expect(signIn).toHaveBeenCalledTimes(1);

      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });

      expect(shown(RATE_LIMIT)).toHaveLength(0);
      const resumed = screen.getByRole('button', { name: 'Sign in' });
      expect(resumed).not.toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(resumed);
      expect(signIn).toHaveBeenCalledTimes(2);
    });

    it('should show a rate limit of the GitHub sign-in with its time, keep Sign in with GitHub unavailable until the reset, then allow it', async () => {
      vi.useFakeTimers({ now: new Date(2026, 11, 13, 15, 41), toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      const start = vi.fn(() => {
        throw { kind: 'rateLimited', resumeAt: resumeAt() };
      });
      installTauriMocks({ start_device_sign_in: start });
      render(<SignInScreen />);
      fireEvent.click(screen.getByRole('button', { name: 'Sign in with GitHub' }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });

      expect(shown(RATE_LIMIT)).toHaveLength(1);
      const button = screen.getByRole('button', { name: 'Sign in with GitHub' });
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveAccessibleDescription('Unavailable until 3:42 PM');
      fireEvent.click(button);
      expect(start).toHaveBeenCalledTimes(1);

      await act(async () => {
        vi.advanceTimersByTime(60_000);
      });

      expect(shown(RATE_LIMIT)).toHaveLength(0);
      const resumed = screen.getByRole('button', { name: 'Sign in with GitHub' });
      expect(resumed).not.toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(resumed);
      expect(start).toHaveBeenCalledTimes(2);
    });
  });
});
