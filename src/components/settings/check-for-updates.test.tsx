import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppUpdate } from '../../ipc/bindings/AppUpdate';
import type { AppUpdateError } from '../../ipc/bindings/AppUpdateError';
import { useAppUpdateStore } from '../../store/app-update-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { setAnnouncer } from '../live-region/announce';
import { CheckForUpdates } from './check-for-updates';

const READY: AppUpdate = { currentVersion: '0.1.0', ready: { version: '0.1.1', installsOnQuit: true, waitingSince: '2026-12-16T09:00:00Z' } };

describe('CheckForUpdates', () => {
  beforeEach(() => {
    useAppUpdateStore.setState({ appUpdate: { currentVersion: '0.1.0', ready: null }, installing: false, installFailures: 0 });
  });

  it.each<[AppUpdateError['kind'], string]>([
    ['noNewerVersion', 'GitThreads is up to date.'],
    ['offline', "You're offline. Connect to the internet to check for a new version."],
    ['downloadFailed', "Couldn't check for or download a new version. Try again later."],
  ])('should show and announce the result of each check that ends with %s', async (kind, text) => {
    const user = userEvent.setup();
    const announced: string[] = [];
    setAnnouncer((message) => announced.push(message));
    installTauriMocks({
      download_app_update: () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw { kind };
      },
    });
    render(<CheckForUpdates />);

    await user.click(screen.getByRole('button', { name: 'Check for updates' }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Check for updates' }));
    expect(await screen.findByText(text)).toBeInTheDocument();

    expect(announced).toEqual([text, text]);
  });

  it('should install the version a check found on the next press', async () => {
    const user = userEvent.setup();
    const restart = vi.fn();
    installTauriMocks({ download_app_update: () => READY, restart_to_update: restart });
    render(<CheckForUpdates />);

    await user.click(screen.getByRole('button', { name: 'Check for updates' }));
    const button = await screen.findByRole('button', { name: 'Restart to update' });
    expect(button).toHaveFocus();
    expect(restart).not.toHaveBeenCalled();
    await user.click(button);

    expect(restart).toHaveBeenCalledOnce();
  });

  it('should offer the restart when a background check finds a version after a check found none', async () => {
    const user = userEvent.setup();
    installTauriMocks({
      download_app_update: () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw { kind: 'noNewerVersion' };
      },
    });
    render(<CheckForUpdates />);
    await user.click(screen.getByRole('button', { name: 'Check for updates' }));
    await screen.findByText('GitThreads is up to date.');

    act(() => useAppUpdateStore.setState({ appUpdate: READY }));

    expect(screen.getByRole('button', { name: 'Restart to update' })).toBeInTheDocument();
    expect(screen.queryByText('GitThreads is up to date.')).not.toBeInTheDocument();
  });
});
