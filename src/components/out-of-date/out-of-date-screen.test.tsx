import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppUpdate } from '../../ipc/bindings/AppUpdate';
import type { AppUpdateError } from '../../ipc/bindings/AppUpdateError';
import { LATEST_RELEASE_URL } from '../../release-page';
import { useAppUpdateStore } from '../../store/app-update-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { LiveRegion } from '../live-region/live-region';
import { OutOfDateScreen } from './out-of-date-screen';

const NOTHING_READY: AppUpdate = { currentVersion: '0.1.0', ready: null };

function ready(installsOnQuit: boolean): AppUpdate {
  return { currentVersion: '0.1.0', ready: { version: '0.1.1', installsOnQuit } };
}

function rejectWith(kind: AppUpdateError['kind']): () => never {
  return () => {
    // eslint-disable-next-line @typescript-eslint/only-throw-error
    throw { kind };
  };
}

/** The message on the screen, as opposed to the copy of it in the live region. */
function messageOnScreen(text: string) {
  return screen.queryByText(text, { selector: ':not([aria-live])' });
}

function liveRegion() {
  return document.querySelector('[aria-live="polite"]');
}

function renderScreen() {
  return render(
    <>
      <LiveRegion />
      <OutOfDateScreen />
    </>
  );
}

describe('OutOfDateScreen', () => {
  beforeEach(() => {
    useAppUpdateStore.setState({ appUpdate: NOTHING_READY });
  });

  it('should show the heading and open the latest release page from the link', async () => {
    const user = userEvent.setup();
    const openLink = vi.fn();
    installTauriMocks({ open_link: openLink });
    renderScreen();

    expect(screen.getByRole('heading', { level: 1, name: 'This version of GitThreads is out of date.' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Go to the release page' }));

    expect(openLink).toHaveBeenCalledWith({ url: LATEST_RELEASE_URL });
  });

  it('should offer the address to copy when the link will not open', async () => {
    const user = userEvent.setup();
    installTauriMocks({
      open_link: () => {
        throw new Error('no browser');
      },
    });
    renderScreen();

    await user.click(screen.getByRole('button', { name: 'Go to the release page' }));

    expect(await screen.findByRole('region', { name: "Couldn't open GitHub" })).toHaveFocus();
    expect(screen.getByTestId('fallback-link')).toHaveTextContent(LATEST_RELEASE_URL);
  });

  it('should offer Restart to update at once when a version is already ready', () => {
    useAppUpdateStore.setState({ appUpdate: ready(true) });
    renderScreen();

    expect(screen.getByRole('button', { name: 'Restart to update' })).toBeInTheDocument();
    expect(screen.getByText('GitThreads 0.1.1 is ready.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Update GitThreads' })).not.toBeInTheDocument();
  });

  it('should hide the release page link while a version is ready until installing it fails', async () => {
    const user = userEvent.setup();
    useAppUpdateStore.setState({ appUpdate: ready(true) });
    installTauriMocks({ restart_to_update: rejectWith('installFailed') });
    renderScreen();

    expect(screen.queryByRole('button', { name: 'Go to the release page' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Restart to update' }));

    expect(await screen.findByRole('button', { name: 'Go to the release page' })).toBeInTheDocument();
  });

  it('should offer Restart to update after Update GitThreads downloads the version', async () => {
    const user = userEvent.setup();
    installTauriMocks({ download_app_update: () => ready(true) });
    renderScreen();

    await user.click(screen.getByRole('button', { name: 'Update GitThreads' }));

    expect(await screen.findByRole('button', { name: 'Restart to update' })).toBeInTheDocument();
    expect(screen.getByText('GitThreads 0.1.1 is ready.')).toBeInTheDocument();
  });

  it('should keep focus on the button when it turns into Restart to update', async () => {
    const user = userEvent.setup();
    installTauriMocks({ download_app_update: () => ready(true) });
    renderScreen();

    await user.click(screen.getByRole('button', { name: 'Update GitThreads' }));

    expect(await screen.findByRole('button', { name: 'Restart to update' })).toHaveFocus();
  });

  it('should call download_app_update once while the first call is pending', async () => {
    const user = userEvent.setup();
    const download = vi.fn(() => new Promise<AppUpdate>(() => undefined));
    installTauriMocks({ download_app_update: download });
    renderScreen();

    await user.click(screen.getByRole('button', { name: 'Update GitThreads' }));
    await user.click(screen.getByRole('button', { name: 'Update GitThreads' }));

    expect(download).toHaveBeenCalledTimes(1);
  });

  it.each([
    [true, false],
    [false, true],
  ])('should show the password line only when installsOnQuit is false: installsOnQuit %s', (installsOnQuit, shown) => {
    useAppUpdateStore.setState({ appUpdate: ready(installsOnQuit) });
    renderScreen();

    expect(screen.queryByText('Your computer will ask for a password to install it.') !== null).toBe(shown);
  });

  it('should show and announce the offline text', async () => {
    const user = userEvent.setup();
    installTauriMocks({ download_app_update: rejectWith('offline') });
    renderScreen();

    await user.click(screen.getByRole('button', { name: 'Update GitThreads' }));

    const text = "You're offline. Connect to the internet to download the new version.";
    await waitFor(() => expect(messageOnScreen(text)).toBeInTheDocument());
    await waitFor(() => expect(liveRegion()).toHaveTextContent(text));
  });

  it('should show the no-newer-version text', async () => {
    const user = userEvent.setup();
    installTauriMocks({ download_app_update: rejectWith('noNewerVersion') });
    renderScreen();

    await user.click(screen.getByRole('button', { name: 'Update GitThreads' }));

    await waitFor(() => expect(messageOnScreen('No newer version is available yet. Go to the release page to check.')).toBeInTheDocument());
  });

  it('should show and announce the download failure text', async () => {
    const user = userEvent.setup();
    installTauriMocks({ download_app_update: rejectWith('downloadFailed') });
    renderScreen();

    await user.click(screen.getByRole('button', { name: 'Update GitThreads' }));

    const text = "Couldn't download the new version. Try again, or go to the release page.";
    await waitFor(() => expect(messageOnScreen(text)).toBeInTheDocument());
    await waitFor(() => expect(liveRegion()).toHaveTextContent(text));
    expect(screen.getByRole('button', { name: 'Update GitThreads' })).toHaveFocus();
  });

  it('should clear the message on the next click', async () => {
    const user = userEvent.setup();
    let calls = 0;
    installTauriMocks({
      download_app_update: () => {
        calls += 1;
        if (calls === 1) {
          return rejectWith('downloadFailed')();
        }
        return new Promise<AppUpdate>(() => undefined);
      },
    });
    renderScreen();
    await user.click(screen.getByRole('button', { name: 'Update GitThreads' }));
    const text = "Couldn't download the new version. Try again, or go to the release page.";
    await waitFor(() => expect(messageOnScreen(text)).toBeInTheDocument());

    await user.click(screen.getByRole('button', { name: 'Update GitThreads' }));

    // The slot keeps the message mounted until its exit animation ends, which jsdom never plays.
    // jsdom has no CSS animations, so React listens for the prefixed end event and the test sends that one.
    /* eslint-disable testing-library/no-node-access */
    await waitFor(() => expect(messageOnScreen(text)?.closest('[class*="exit"]')).toBeTruthy());
    fireEvent(messageOnScreen(text)!.closest('[class*="exit"]')!, new Event('webkitAnimationEnd', { bubbles: true }));
    /* eslint-enable testing-library/no-node-access */
    expect(messageOnScreen(text)).not.toBeInTheDocument();
  });
});
