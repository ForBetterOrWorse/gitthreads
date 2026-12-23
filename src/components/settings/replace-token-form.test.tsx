import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../../ipc/bindings/Session';
import type { TokenCheck } from '../../ipc/bindings/TokenCheck';
import { useSessionStore } from '../../store/session-store';
import { useSyncStore } from '../../store/sync-store';
import { NO_EXPIRY_DISMISSED_KEY } from '../../store/storage-keys';
import { installTauriMocks } from '../../test/tauri-mocks';
import { LiveRegion } from '../live-region/live-region';
import { ReplaceTokenForm } from './replace-token-form';
import { setReportedOnline } from '../../test/reported-connection';

const account = { id: 1, login: 'octocat', avatarUrl: 'https://example.test/a.png' };
const signedIn: Session = { status: 'signedIn', account, authMethod: 'pat', tokenExpiresAt: null, mockMode: true };

function Harness() {
  return (
    <>
      <LiveRegion />
      <ReplaceTokenForm />
    </>
  );
}

async function openAndSubmit(user: ReturnType<typeof userEvent.setup>, token = 'ghp_mock') {
  await user.type(screen.getByLabelText('Personal access token'), token);
  await user.click(screen.getByRole('button', { name: 'Replace token' }));
}

describe('ReplaceTokenForm', () => {
  beforeEach(() => {
    useSessionStore.setState({ session: signedIn });
    useSyncStore.setState({ syncStatus: null });
    localStorage.clear();
  });

  function install(check: TokenCheck, signIn = vi.fn(() => signedIn)) {
    installTauriMocks({ validate_token: () => check, sign_in: signIn });
    return signIn;
  }

  it('should replace the token for the same account, clear the field and dismissal, and show the result', async () => {
    const user = userEvent.setup();
    localStorage.setItem(NO_EXPIRY_DISMISSED_KEY, '1');
    const signIn = install({ account, sameAccount: true });
    // Without the live region, the only copy of the message is the one on screen.
    render(<ReplaceTokenForm />);

    await openAndSubmit(user);

    await waitFor(() => expect(screen.getByLabelText('Personal access token')).toHaveValue(''));
    expect(signIn).toHaveBeenCalledWith({ token: 'ghp_mock' });
    expect(localStorage.getItem(NO_EXPIRY_DISMISSED_KEY)).toBeNull();
    expect(screen.getByText('Token replaced.')).toBeInTheDocument();
  });

  it('should leave Replace token unavailable offline and validate nothing', async () => {
    setReportedOnline(false);
    const user = userEvent.setup();
    const validate = vi.fn(() => ({ account, sameAccount: true }));
    installTauriMocks({ validate_token: validate });
    useSyncStore.setState({ syncStatus: { state: 'offline', lastUpdatedAt: null, firstSyncLeft: null } });
    render(<Harness />);

    await openAndSubmit(user);
    await user.type(screen.getByLabelText('Personal access token'), '{Enter}');

    const button = screen.getByRole('button', { name: 'Replace token' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveAccessibleDescription('Unavailable offline');
    expect(validate).not.toHaveBeenCalled();
  });

  it.each([
    [true, true],
    [false, false],
  ])('should show the mock tokens to switch between only in mock mode (mock mode: %s)', (mockMode, shown) => {
    useSessionStore.setState({ session: { ...signedIn, mockMode } });
    installTauriMocks({});
    render(<ReplaceTokenForm />);

    expect(screen.getByLabelText('Personal access token').hasAttribute('placeholder')).toBe(shown);
    expect(screen.queryByPlaceholderText('Use ghp_octocat or ghp_2_octocat') !== null).toBe(shown);
  });

  it('should show the refusal and not sign in when the token is for a different account', async () => {
    const user = userEvent.setup();
    const signIn = install({ account: { ...account, login: 'hubot' }, sameAccount: false });
    render(<Harness />);

    await openAndSubmit(user);

    expect((await screen.findAllByText("The token you used is for hubot, and you're signed in as octocat. To switch accounts, sign out first.")).length).toBeGreaterThan(0);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(signIn).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Personal access token')).toHaveValue('ghp_mock');
  });

  it('should show the same refusal when the sign-in is refused for another account after validation', async () => {
    const user = userEvent.setup();
    installTauriMocks({
      validate_token: () => ({ account, sameAccount: true }),
      sign_in: () => {
        throw { kind: 'otherAccount', signedIn: 'octocat', attempted: 'hubot' };
      },
    });
    render(<Harness />);

    await openAndSubmit(user);

    expect((await screen.findAllByText("The token you used is for hubot, and you're signed in as octocat. To switch accounts, sign out first.")).length).toBeGreaterThan(0);
  });

  it('should show the Replace token server message when GitHub is having trouble', async () => {
    const user = userEvent.setup();
    installTauriMocks({
      validate_token: () => {
        throw { kind: 'serverError' };
      },
    });
    render(<Harness />);

    await openAndSubmit(user);

    expect((await screen.findAllByText("Couldn't replace the token. GitHub is having trouble. Try again in a few minutes.")).length).toBeGreaterThan(0);
  });

  it.each([
    ['validate_token', { kind: 'invalid' }, "Couldn't sign in with this token. Check that you copied all of it and that it hasn't expired."],
    ['validate_token', { kind: 'sameToken' }, "This is the token you're already signed in with. Paste a new token."],
    ['sign_in', { kind: 'notClassic' }, "Use a classic token instead. Fine-grained tokens can't read notifications."],
  ])('should show the refusal from %s and keep the token in the form', async (command, refusal, message) => {
    const user = userEvent.setup();
    installTauriMocks({
      validate_token: () => {
        if (command === 'validate_token') {
          throw refusal;
        }
        return { account, sameAccount: true };
      },
      sign_in: () => {
        throw refusal;
      },
    });
    render(<Harness />);

    await openAndSubmit(user);

    expect((await screen.findAllByText(message)).length).toBeGreaterThan(0);
    expect(screen.getByLabelText('Personal access token')).toHaveValue('ghp_mock');
  });
});
