import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeviceCode } from '../../ipc/bindings/DeviceCode';
import type { DeviceSignInFailure } from '../../ipc/bindings/DeviceSignInFailure';
import type { Session } from '../../ipc/bindings/Session';
import { useSessionStore } from '../../store/session-store';
import { emitMockEvent, installTauriMocks } from '../../test/tauri-mocks';
import { LiveRegion } from '../live-region/live-region';
import { DevicePanel } from './device-panel';

const code: DeviceCode = { userCode: 'WDJB-MJHT', verificationUri: 'https://github.com/login/device', expiresAt: '2026-11-17T12:15:00Z' };
const account = { id: 1, login: 'octocat', avatarUrl: 'https://example.test/a.png' };
const signedIn: Session = { status: 'signedIn', account, authMethod: 'oauth', tokenExpiresAt: null, mockMode: true };

function setup(overrides: Partial<Parameters<typeof installTauriMocks>[0]> = {}) {
  const start = vi.fn((): DeviceCode | Promise<DeviceCode> => code);
  const cancel = vi.fn();
  const openLink = vi.fn();
  installTauriMocks({ start_device_sign_in: start, cancel_device_sign_in: cancel, open_link: openLink, ...overrides });
  return { start, cancel, openLink };
}

function renderPanel(props: Partial<Parameters<typeof DevicePanel>[0]> = {}) {
  return render(
    <>
      <LiveRegion />
      <DevicePanel onUseToken={vi.fn()} onProblem={vi.fn()} {...props} />
    </>
  );
}

async function startFlow(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Sign in with GitHub' }));
  await screen.findByTestId('device-code');
}

describe('DevicePanel', () => {
  beforeEach(() => {
    useSessionStore.setState({ session: { ...signedIn, status: 'signedOut', account: null, authMethod: null } });
  });

  it('should lead with the Sign in with GitHub button and leave focus at the top of the page', () => {
    setup();
    renderPanel();

    expect(screen.getByRole('button', { name: 'Sign in with GitHub' })).toBeInTheDocument();
    expect(document.body).toHaveFocus();
    expect(screen.queryByTestId('device-code')).not.toBeInTheDocument();
  });

  it('should show the code without opening GitHub', async () => {
    const user = userEvent.setup();
    const { start, openLink } = setup();
    renderPanel();

    await startFlow(user);

    expect(start).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('device-code')).toHaveTextContent('WDJB-MJHT');
    expect(openLink).not.toHaveBeenCalled();
  });

  it('should announce the code through the live region and move focus to Open GitHub', async () => {
    const user = userEvent.setup();
    setup();
    renderPanel();

    await startFlow(user);

    expect(await screen.findByText(/Your sign-in code is W D J B/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open GitHub' })).toHaveFocus();
  });

  it('should open the verification page when Open GitHub is chosen', async () => {
    const user = userEvent.setup();
    const { openLink } = setup();
    renderPanel();
    await startFlow(user);

    await user.click(screen.getByRole('button', { name: 'Open GitHub' }));

    expect(openLink).toHaveBeenCalledWith({ url: 'https://github.com/login/device' });
  });

  it('should copy the code and announce it', async () => {
    const user = userEvent.setup();
    setup();
    renderPanel();
    await startFlow(user);

    await user.click(screen.getByRole('button', { name: 'Copy code' }));

    expect(await navigator.clipboard.readText()).toBe('WDJB-MJHT');
    expect(await screen.findByText('Code copied')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });

  it('should reach Cancel with the keyboard and stop polling', async () => {
    const user = userEvent.setup();
    const { cancel } = setup();
    renderPanel();
    await startFlow(user);

    await user.tab();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Sign-in cancelled.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in with GitHub' })).toHaveFocus();
  });

  it('should cancel the flow when the panel unmounts while waiting', async () => {
    const user = userEvent.setup();
    const { cancel } = setup();
    const { unmount } = renderPanel();
    await startFlow(user);

    unmount();

    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('should not cancel on unmount when no flow was started', () => {
    const { cancel } = setup();
    const { unmount } = renderPanel();

    unmount();

    expect(cancel).not.toHaveBeenCalled();
  });

  it('should cancel a flow whose code arrives after the panel unmounted', async () => {
    const user = userEvent.setup();
    let resolve!: (value: DeviceCode) => void;
    const { cancel } = setup({ start_device_sign_in: () => new Promise<DeviceCode>((done) => (resolve = done)) });
    const { unmount } = renderPanel();
    await user.click(screen.getByRole('button', { name: 'Sign in with GitHub' }));

    unmount();
    expect(cancel).toHaveBeenCalledTimes(1);
    await act(async () => resolve(code));

    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it('should report when a code is showing', async () => {
    const user = userEvent.setup();
    const onWaitingChange = vi.fn();
    setup();
    renderPanel({ onWaitingChange });
    expect(onWaitingChange).toHaveBeenLastCalledWith(false);

    await startFlow(user);

    expect(onWaitingChange).toHaveBeenLastCalledWith(true);
  });

  it.each<[string, DeviceSignInFailure, string]>([
    ['denied', { kind: 'denied' }, 'Sign-in failed. Try again.'],
    ['expired', { kind: 'expired' }, 'The code expired. Try again.'],
    ['other', { kind: 'other' }, 'Something went wrong while signing in with GitHub. Try again later.'],
    ['scope mismatch', { kind: 'scopeMismatch' }, "Can't sign in because GitHub gave GitThreads different permissions than it asked for. On GitHub, go to Settings > Applications > Authorized OAuth Apps, revoke GitThreads, then sign in again."],
    ['full disk', { kind: 'storage', cause: 'diskFull' }, "Couldn't save the session because your disk is full."],
    ['blocked storage', { kind: 'storage', cause: 'credentialStore' }, "Couldn't save the session to your computer's storage. Unlock it, or allow access if it asks."],
    ['unknown storage', { kind: 'storage', cause: 'other' }, "Couldn't save the session on this computer. Try again later."],
  ])('should show the %s ending from the failed event and offer to sign in again', async (_name, failure, message) => {
    const user = userEvent.setup();
    setup();
    renderPanel();
    await startFlow(user);

    await act(async () => emitMockEvent('device-sign-in-failed', { reason: failure }));

    expect(await screen.findByText(message, { selector: ':not([aria-live])' })).toBeInTheDocument();
    expect(screen.queryByTestId('device-code')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in with GitHub' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Use a personal access token' })).toBeInTheDocument();
  });

  it('should announce the failure above the button with the same text it shows', async () => {
    const user = userEvent.setup();
    setup();
    renderPanel();
    await startFlow(user);

    await act(async () => emitMockEvent('device-sign-in-failed', { reason: { kind: 'denied' } }));

    await vi.waitFor(() => expect(screen.getAllByText('Sign-in failed. Try again.').some((match) => match.getAttribute('aria-live') === 'polite')).toBe(true));
  });

  it('should show the disabled ending without a retry, leaving the or divider and the token link', async () => {
    const user = userEvent.setup();
    setup();
    renderPanel();
    await startFlow(user);

    await act(async () => emitMockEvent('device-sign-in-failed', { reason: { kind: 'disabled' } }));

    expect(await screen.findByText('Sign in with GitHub is currently unavailable. Check back later.', { selector: ':not([aria-live])' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in with GitHub' })).not.toBeInTheDocument();
    expect(screen.getByText('or')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use a personal access token' })).toBeInTheDocument();
  });

  it('should start again with a new code when Sign in with GitHub is chosen after the code expired', async () => {
    const user = userEvent.setup();
    const { start } = setup();
    renderPanel();
    await startFlow(user);
    await act(async () => emitMockEvent('device-sign-in-failed', { reason: { kind: 'expired' } }));

    await user.click(await screen.findByRole('button', { name: 'Sign in with GitHub' }));

    await screen.findByTestId('device-code');
    expect(start).toHaveBeenCalledTimes(2);
  });

  it.each<[string, DeviceSignInFailure]>([
    ['offline', { kind: 'offline' }],
    ['rate limited', { kind: 'rateLimited', resumeAt: '2026-12-13T15:42:00Z' }],
    ['server error', { kind: 'serverError' }],
  ])('should hand a %s rejection from starting to the screen and show nothing itself', async (_name, failure) => {
    const user = userEvent.setup();
    const onProblem = vi.fn();
    setup({
      start_device_sign_in: () => {
        throw failure;
      },
    });
    renderPanel({ onProblem });

    await user.click(screen.getByRole('button', { name: 'Sign in with GitHub' }));

    await vi.waitFor(() => expect(onProblem).toHaveBeenLastCalledWith(failure));
    expect(screen.queryByText(/reach GitHub|rate limit|having trouble/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in with GitHub' })).toHaveFocus();
  });

  it.each<[string, DeviceSignInFailure]>([
    ['offline', { kind: 'offline' }],
    ['rate limited', { kind: 'rateLimited', resumeAt: '2026-12-13T15:42:00Z' }],
    ['server error', { kind: 'serverError' }],
  ])('should hand a %s ending from the failed event to the screen and offer to sign in again', async (_name, failure) => {
    const user = userEvent.setup();
    const onProblem = vi.fn();
    setup();
    renderPanel({ onProblem });
    await startFlow(user);

    await act(async () => emitMockEvent('device-sign-in-failed', { reason: failure }));

    expect(onProblem).toHaveBeenLastCalledWith(failure);
    expect(await screen.findByRole('button', { name: 'Sign in with GitHub' })).toHaveFocus();
    expect(screen.queryByTestId('device-code')).not.toBeInTheDocument();
  });

  it('should clear the screen problem when a new attempt starts', async () => {
    const user = userEvent.setup();
    const onProblem = vi.fn();
    setup();
    renderPanel({ onProblem });

    await user.click(screen.getByRole('button', { name: 'Sign in with GitHub' }));

    expect(onProblem).toHaveBeenCalledWith(null);
  });

  it('should leave Sign in with GitHub unavailable with the reason in a tooltip and start nothing', async () => {
    const user = userEvent.setup();
    const onProblem = vi.fn();
    const { start } = setup();
    renderPanel({ onProblem, unavailableReason: 'Unavailable until 3:42 PM' });
    const button = screen.getByRole('button', { name: 'Sign in with GitHub' });
    expect(button).toHaveAttribute('aria-disabled', 'true');

    await user.click(button);
    await user.hover(button);

    expect(start).not.toHaveBeenCalled();
    expect(onProblem).not.toHaveBeenCalled();
    expect(await screen.findByText('Unavailable until 3:42 PM')).toBeInTheDocument();
  });

  it('should treat an unknown rejection as the other failure', async () => {
    const user = userEvent.setup();
    setup({
      start_device_sign_in: () => {
        throw 'boom';
      },
    });
    renderPanel();

    await user.click(screen.getByRole('button', { name: 'Sign in with GitHub' }));

    expect(await screen.findByText('Something went wrong while signing in with GitHub. Try again later.', { selector: ':not([aria-live])' })).toBeInTheDocument();
  });
});
