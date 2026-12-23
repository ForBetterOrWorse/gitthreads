import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeviceCode } from '../../ipc/bindings/DeviceCode';
import type { ReadProjectChangesSettings } from '../../ipc/bindings/ReadProjectChangesSettings';
import type { SignInError } from '../../ipc/bindings/SignInError';
import { useSessionStore } from '../../store/session-store';
import { emitMockEvent, installTauriMocks } from '../../test/tauri-mocks';
import { PermissionsSettings } from './permissions-settings';

const code: DeviceCode = { userCode: 'WDJB-MJHT', verificationUri: 'https://github.com/login/device', expiresAt: '2026-11-17T12:15:00Z' };
const off: ReadProjectChangesSettings = { enabled: false, turnedOffByApp: false, scopeStatus: 'unknown' };
const granted: ReadProjectChangesSettings = { enabled: true, turnedOffByApp: false, scopeStatus: 'granted' };

function signInWith(authMethod: 'pat' | 'oauth') {
  useSessionStore.setState({ session: { status: 'signedIn', account: { id: 1, login: 'octocat', avatarUrl: '' }, authMethod, tokenExpiresAt: null, mockMode: true } });
}

/** A setting held in the test, like the one Rust holds. `onTurnOn` decides what turning it on does. */
function setup(initial: ReadProjectChangesSettings, onTurnOn: (current: { value: ReadProjectChangesSettings }) => DeviceCode | null = () => null) {
  const current = { value: initial };
  const cancel = vi.fn();
  installTauriMocks({
    get_read_project_changes: () => current.value,
    set_read_project_changes: ({ enabled }) => {
      if (!enabled) {
        current.value = { ...current.value, enabled: false };
        return null;
      }
      return onTurnOn(current);
    },
    cancel_device_sign_in: cancel,
    open_link: () => undefined,
  });
  return { current, cancel };
}

const toggle = () => screen.findByRole('button', { name: 'Read project changes' });
const isOn = () => screen.getByRole('button', { name: 'Read project changes' }).getAttribute('aria-pressed') === 'true';

describe('PermissionsSettings', () => {
  beforeEach(() => {
    signInWith('pat');
  });

  it.each([
    ['missing', /Your token doesn't have the/],
    ['writeAccess', /which can also change your projects/],
  ] as const)('should keep the switch off and explain a token whose scope status is %s', async (scopeStatus, message) => {
    const user = userEvent.setup();
    setup(off, (current) => {
      current.value = { ...current.value, scopeStatus };
      return null;
    });
    render(<PermissionsSettings />);

    await user.click(await toggle());

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(isOn()).toBe(false);
  });

  it.each([
    [{ kind: 'extraScopes', extra: ['gist'] }, /Your token has scopes GitThreads doesn't use/, "doesn't use: gist."],
    [{ kind: 'missingScopes', missing: ['repo'] }, /Your token is missing scopes/, 'missing scopes: repo.'],
  ] satisfies [SignInError, RegExp, string][])('should name the scope and offer GitHub when turning on is rejected with $kind', async (error, lead, named) => {
    const user = userEvent.setup();
    setup(off, () => {
      throw error;
    });
    render(<PermissionsSettings />);

    await user.click(await toggle());

    const message = await screen.findByText(lead);
    expect(message).toHaveTextContent(named);
    expect(within(message).getByRole('button', { name: 'GitHub' })).toBeInTheDocument();
    expect(isOn()).toBe(false);
  });

  it('should turn on once the token has the scope, then off again', async () => {
    const user = userEvent.setup();
    setup(off, (current) => {
      current.value = granted;
      return null;
    });
    render(<PermissionsSettings />);

    await user.click(await toggle());
    await vi.waitFor(() => expect(isOn()).toBe(true));
    await user.click(screen.getByRole('button', { name: 'Read project changes' }));

    await vi.waitFor(() => expect(isOn()).toBe(false));
  });

  it.each([
    ['pat', 'token settings', 'GitThreads shows a code to enter on GitHub'],
    ['oauth', 'GitThreads shows a code to enter on GitHub', 'token settings'],
  ] as const)('should show the %s instruction and not the other', async (authMethod, shown, hidden) => {
    signInWith(authMethod);
    setup(off);
    render(<PermissionsSettings />);
    await toggle();

    expect(screen.getByText(shown, { exact: false })).toBeInTheDocument();
    expect(screen.queryByText(hidden, { exact: false })).not.toBeInTheDocument();
  });

  it.each([
    ['pat', "because your token doesn't have the"],
    ['oauth', "because GitThreads doesn't have permission to read your projects"],
  ] as const)('should say why the app turned the setting off for %s sign-in, until the setting is on', async (authMethod, text) => {
    signInWith(authMethod);
    const { current } = setup({ enabled: false, turnedOffByApp: true, scopeStatus: 'missing' });
    render(<PermissionsSettings />);

    expect(await screen.findByText(text, { exact: false })).toBeInTheDocument();

    current.value = granted;
    await act(async () => emitMockEvent('read-project-changes-changed', null));

    await vi.waitFor(() => expect(screen.queryByText(text, { exact: false })).not.toBeInTheDocument());
    expect(isOn()).toBe(true);
  });

  describe('browser sign-in', () => {
    beforeEach(() => {
      signInWith('oauth');
    });

    it('should show the code in a dialog, and cancelling it ends the flow and leaves the switch off', async () => {
      const user = userEvent.setup();
      const { cancel } = setup(off, () => code);
      render(<PermissionsSettings />);

      await user.click(await toggle());
      expect(await screen.findByTestId('device-code')).toHaveTextContent('WDJB-MJHT');
      await user.click(screen.getByRole('button', { name: 'Cancel' }));

      expect(screen.queryByTestId('device-code')).not.toBeInTheDocument();
      await vi.waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
      expect(isOn()).toBe(false);
    });

    it('should close the dialog and turn the switch on when GitHub grants the scope', async () => {
      const user = userEvent.setup();
      const { current } = setup(off, () => code);
      render(<PermissionsSettings />);
      await user.click(await toggle());
      await screen.findByTestId('device-code');

      current.value = granted;
      await act(async () => emitMockEvent('read-project-changes-changed', null));

      await vi.waitFor(() => expect(screen.queryByTestId('device-code')).not.toBeInTheDocument());
      expect(isOn()).toBe(true);
    });

    it('should close the dialog and say so inline when the flow fails', async () => {
      const user = userEvent.setup();
      setup(off, () => code);
      render(<PermissionsSettings />);
      await user.click(await toggle());
      await screen.findByTestId('device-code');

      await act(async () => emitMockEvent('device-sign-in-failed', { reason: { kind: 'expired' } }));

      expect(screen.queryByTestId('device-code')).not.toBeInTheDocument();
      expect(await screen.findByText("You didn't approve in time. Try again.")).toBeInTheDocument();
      expect(isOn()).toBe(false);
    });

    it('should ignore a failed sign-in this section did not start', async () => {
      setup(off);
      render(<PermissionsSettings />);
      await toggle();

      await act(async () => emitMockEvent('device-sign-in-failed', { reason: { kind: 'expired' } }));

      expect(screen.queryByText("You didn't approve in time. Try again.")).not.toBeInTheDocument();
    });
  });
});
