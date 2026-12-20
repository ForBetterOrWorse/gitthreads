import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { platform } from '@tauri-apps/plugin-os';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppUpdateStore } from '../../store/app-update-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { setAnnouncer } from '../live-region/announce';
import { InstallFailedBanner } from './install-failed-banner';

const FAILURE = "Couldn't install the new version. Try again, and enter a password if your computer asks for one.";

/** Primer renders the action twice, one per layout, and hides one with CSS that jsdom doesn't apply. */
function tryAgainButton() {
  return screen.getAllByRole('button', { name: 'Try again' })[0];
}

describe('InstallFailedBanner', () => {
  beforeEach(() => {
    vi.mocked(platform).mockReturnValue('linux');
    useAppUpdateStore.setState({ appUpdate: { currentVersion: '0.1.0', ready: { version: '0.1.1', installsOnQuit: true, waitingSince: '2026-12-16T09:00:00Z' } }, installing: false, installFailures: 0 });
    installTauriMocks({
      restart_to_update: () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw { kind: 'installFailed' };
      },
    });
  });

  it('should show and announce each failed install, including one from Try again', async () => {
    const user = userEvent.setup();
    const announced: string[] = [];
    setAnnouncer((message) => announced.push(message));
    render(<InstallFailedBanner onDismissed={vi.fn()} />);

    await act(() => useAppUpdateStore.getState().restartToUpdate());
    expect(await screen.findByText(FAILURE)).toBeInTheDocument();

    await user.click(tryAgainButton());

    await waitFor(() => expect(announced).toEqual([FAILURE, FAILURE]));
    expect(screen.getByText(FAILURE)).toBeInTheDocument();
  });

  it.each([
    ['offline', "You're offline. Connect to the internet to download the new version."],
    ['downloadFailed', "Couldn't download the new version."],
  ])('should say the download failed, not the install, when a %s answer ends it', async (kind, message) => {
    installTauriMocks({
      restart_to_update: () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw { kind };
      },
    });
    render(<InstallFailedBanner onDismissed={vi.fn()} />);

    await act(() => useAppUpdateStore.getState().restartToUpdate());

    expect(await screen.findByText(message)).toBeInTheDocument();
  });

  it('should hand focus back when dismissed', async () => {
    const user = userEvent.setup();
    const onDismissed = vi.fn();
    render(<InstallFailedBanner onDismissed={onDismissed} />);
    await act(() => useAppUpdateStore.getState().restartToUpdate());
    await screen.findByText(FAILURE);

    await user.click(screen.getByRole('button', { name: 'Dismiss banner' }));

    expect(onDismissed).toHaveBeenCalledOnce();
  });
});
