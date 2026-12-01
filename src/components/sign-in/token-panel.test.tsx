import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { SignInError } from '../../ipc/bindings/SignInError';
import { installTauriMocks } from '../../test/tauri-mocks';
import { LiveRegion } from '../live-region/live-region';
import { TokenPanel } from './token-panel';

const noop = () => Promise.resolve();

describe('TokenPanel', () => {
  it('should hide the token until the user shows it, and name the button for its next action', async () => {
    const user = userEvent.setup();
    render(<TokenPanel onSubmit={noop} error={null} busy={false} />);
    const field = screen.getByLabelText('Personal access token');
    expect(field).toHaveAttribute('type', 'password');
    expect(field).toHaveAttribute('autocomplete', 'off');

    await user.click(screen.getByRole('button', { name: 'Show token' }));

    expect(field).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: 'Hide token' })).toBeInTheDocument();
  });

  it.each<[string, SignInError, string]>([
    ['invalid', { kind: 'invalid' }, "Couldn't sign in with this token. Check that you copied all of it and that it hasn't expired."],
    ['notClassic', { kind: 'notClassic' }, 'Use a classic token instead'],
    ['missingScopes', { kind: 'missingScopes', missing: ['repo', 'read:org'] }, 'The token is missing scopes: repo, read:org. Go to GitHub and update the token settings.'],
    ['extraScopes', { kind: 'extraScopes', extra: ['admin:org', 'user'] }, "The token has scopes GitThreads doesn't use: admin:org, user. Go to GitHub and keep only notifications, read:org, and repo selected."],
  ])('should show the %s refusal under the field and move focus to the field', (_kind, error, text) => {
    render(<TokenPanel onSubmit={noop} error={error} busy={false} />);

    const field = screen.getByLabelText('Personal access token');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAccessibleDescription(expect.stringContaining(text));
    expect(field).toHaveFocus();
  });

  it.each<[string, SignInError, string]>([
    ['network', { kind: 'network', message: 'timed out' }, 'timed out'],
    ['full disk', { kind: 'storage', cause: 'diskFull' }, "Couldn't save the session because your disk is full."],
    ['blocked storage', { kind: 'storage', cause: 'credentialStore' }, "Couldn't save the session to your computer's storage. Unlock it, or allow access if it asks."],
    ['unknown storage', { kind: 'storage', cause: 'other' }, "Couldn't save the session on this computer. Try again later."],
  ])('should show and announce the %s failure above the button and leave the field unmarked', async (_kind, error, text) => {
    render(
      <>
        <LiveRegion />
        <TokenPanel onSubmit={noop} error={error} busy={false} />
      </>
    );

    const field = screen.getByLabelText('Personal access token');
    expect(field).not.toHaveAttribute('aria-invalid');
    expect(field).not.toHaveAccessibleDescription(expect.stringContaining(text));
    const message = screen.getAllByText(text).find((match) => match.getAttribute('aria-live') !== 'polite');
    const button = screen.getByRole('button', { name: 'Sign in' });
    expect(message).toBeDefined();
    expect(message!.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(() => {
      expect(screen.getAllByText(text).some((match) => match.getAttribute('aria-live') === 'polite')).toBe(true);
    });
  });

  it('should link the field to the instructions and the error', () => {
    render(<TokenPanel onSubmit={noop} error={{ kind: 'invalid' }} busy={false} />);

    expect(screen.getByLabelText('Personal access token')).toHaveAccessibleDescription(expect.stringMatching(/Go to GitHub.s classic token page.*Paste the token below.*Couldn't sign in with this token/s));
  });

  it('should keep the token explanation out of the field description', () => {
    render(<TokenPanel onSubmit={noop} error={null} busy={false} />);

    expect(screen.getByLabelText('Personal access token')).not.toHaveAccessibleDescription(expect.stringContaining('Why a personal access token?'));
  });

  it('should keep the collapsed scope list out of the field description', async () => {
    const user = userEvent.setup();
    render(<TokenPanel onSubmit={noop} error={null} busy={false} />);

    await user.click(screen.getByText('Illustration of the required scopes'));

    expect(screen.getByRole('img', { name: /scope list/ })).toBeInTheDocument();
    expect(screen.getByLabelText('Personal access token')).not.toHaveAccessibleDescription(expect.stringContaining('Full control'));
  });

  it('should send the token and clear the field once the sign-in resolves', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(noop);
    render(<TokenPanel onSubmit={onSubmit} error={null} busy={false} />);
    const field = screen.getByLabelText('Personal access token');

    await user.type(field, 'ghp_mock');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(onSubmit).toHaveBeenCalledWith('ghp_mock');
    await waitFor(() => expect(field).toHaveValue(''));
  });

  it('should keep the token when the sign-in is refused', async () => {
    const user = userEvent.setup();
    render(<TokenPanel onSubmit={() => Promise.reject({ kind: 'invalid' })} error={null} busy={false} />);
    const field = screen.getByLabelText('Personal access token');

    await user.type(field, 'ghp_bad');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(field).toHaveValue('ghp_bad');
  });

  it('should not submit an empty token', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(noop);
    render(<TokenPanel onSubmit={onSubmit} error={null} busy={false} />);

    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('should not submit while busy', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn(noop);
    render(<TokenPanel onSubmit={onSubmit} error={null} busy />);

    await user.type(screen.getByLabelText('Personal access token'), 'ghp_mock');
    await user.keyboard('{Enter}');

    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('should open the GitHub token page through the app from the first step', async () => {
    const user = userEvent.setup();
    const openLink = vi.fn();
    installTauriMocks({ open_link: openLink });
    render(<TokenPanel onSubmit={noop} error={null} busy={false} />);

    await user.click(screen.getByRole('button', { name: "GitHub's classic token page" }));

    expect(openLink).toHaveBeenCalledWith({
      url: 'https://github.com/settings/tokens/new?scopes=notifications,read:org,repo&description=GitThreads',
    });
  });

  it('should show the link to copy and drop the first step link when the browser does not open', async () => {
    const user = userEvent.setup();
    installTauriMocks({
      open_link: () => {
        throw new Error('no browser');
      },
    });
    render(
      <>
        <LiveRegion />
        <TokenPanel onSubmit={noop} error={null} busy={false} />
      </>
    );

    await user.click(screen.getByRole('button', { name: "GitHub's classic token page" }));

    expect(await screen.findByText("Couldn't open GitHub")).toBeInTheDocument();
    expect(screen.getByText('Copy this link and paste it into your browser.')).toBeInTheDocument();
    expect(screen.getByTestId('fallback-link')).toHaveTextContent('https://github.com/settings/tokens/new?scopes=notifications,read:org,repo&description=GitThreads');
    expect(screen.queryByRole('button', { name: "GitHub's classic token page" })).not.toBeInTheDocument();
    expect(screen.getByText(/Go to GitHub's classic token page/)).toBeInTheDocument();
    const fallback = screen.getByRole('region', { name: "Couldn't open GitHub" });
    expect(fallback).toHaveFocus();
    expect(fallback).toHaveAccessibleDescription('Copy this link and paste it into your browser.');
  });

  it('should copy the link from the fallback', async () => {
    const user = userEvent.setup();
    installTauriMocks({
      open_link: () => {
        throw new Error('no browser');
      },
    });
    render(<TokenPanel onSubmit={noop} error={null} busy={false} />);
    await user.click(screen.getByRole('button', { name: "GitHub's classic token page" }));

    await user.click(await screen.findByRole('button', { name: 'Copy link' }));

    expect(await navigator.clipboard.readText()).toBe('https://github.com/settings/tokens/new?scopes=notifications,read:org,repo&description=GitThreads');
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
  });
});
