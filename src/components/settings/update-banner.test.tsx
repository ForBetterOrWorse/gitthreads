import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppUpdate } from '../../ipc/bindings/AppUpdate';
import { useAppUpdateStore } from '../../store/app-update-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { LiveRegion } from '../live-region/live-region';
import { UpdateBanner } from './update-banner';

function ready(installsOnQuit: boolean): AppUpdate {
  return { currentVersion: '0.1.0', ready: { version: '0.1.1', installsOnQuit } };
}

/** Primer renders the action twice, one per layout, and hides one with CSS that jsdom doesn't apply. */
function restartButton() {
  return screen.getAllByRole('button', { name: /Restart to update/ })[0];
}

function renderBanner() {
  return render(
    <>
      <LiveRegion />
      <UpdateBanner />
    </>
  );
}

describe('UpdateBanner', () => {
  beforeEach(() => {
    useAppUpdateStore.setState({ appUpdate: ready(true) });
  });

  it('should show nothing while no new version is ready', () => {
    useAppUpdateStore.setState({ appUpdate: { currentVersion: '0.1.0', ready: null } });
    const { container } = renderBanner();

    expect(screen.queryByRole('button', { name: /Restart to update/ })).not.toBeInTheDocument();
    expect(container).not.toHaveTextContent('is ready');
  });

  it.each([
    [true, false],
    [false, true],
  ])('should say a password is needed only when installsOnQuit is false: installsOnQuit %s', (installsOnQuit, shown) => {
    useAppUpdateStore.setState({ appUpdate: ready(installsOnQuit) });
    renderBanner();

    expect(screen.getByText('GitThreads 0.1.1 is ready.')).toBeInTheDocument();
    expect(screen.queryByText('Your computer will ask for a password to install it.') !== null).toBe(shown);
  });

  it('should call restart_to_update once while the first call is pending', async () => {
    const user = userEvent.setup();
    const restart = vi.fn(() => new Promise<void>(() => undefined));
    installTauriMocks({ restart_to_update: restart });
    renderBanner();

    await user.click(restartButton());
    await user.click(restartButton());

    expect(restart).toHaveBeenCalledTimes(1);
  });

  it('should show and announce the failure text after installFailed', async () => {
    const user = userEvent.setup();
    installTauriMocks({
      restart_to_update: () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw { kind: 'installFailed' };
      },
    });
    renderBanner();

    await user.click(restartButton());

    const expected = 'Try again, and enter a password if your computer asks for one.';
    expect(await screen.findByText("Couldn't install the new version.")).toBeInTheDocument();
    expect(screen.getByText(expected)).toBeInTheDocument();
    // Only the live region holds the title and description in one string.
    expect(await screen.findByText(`Couldn't install the new version. ${expected}`)).toBeInTheDocument();
  });

  it('should keep focus on Restart to update after a failed install', async () => {
    const user = userEvent.setup();
    installTauriMocks({
      restart_to_update: () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw { kind: 'installFailed' };
      },
    });
    renderBanner();
    await user.click(restartButton());
    await screen.findByText("Couldn't install the new version.");

    expect(restartButton()).toHaveFocus();
  });

  it('should show nothing new after notReady', async () => {
    const user = userEvent.setup();
    installTauriMocks({
      restart_to_update: () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw { kind: 'notReady' };
      },
    });
    renderBanner();

    await user.click(restartButton());

    await waitFor(() => expect(restartButton()).not.toHaveAttribute('aria-disabled', 'true'));
    expect(screen.getByText('GitThreads 0.1.1 is ready.')).toBeInTheDocument();
    expect(screen.queryByText("Couldn't install the new version.")).not.toBeInTheDocument();
  });

  it('should show the ready text again on the next click', async () => {
    const user = userEvent.setup();
    let calls = 0;
    installTauriMocks({
      restart_to_update: () => {
        calls += 1;
        if (calls === 1) {
          // eslint-disable-next-line @typescript-eslint/only-throw-error
          throw { kind: 'installFailed' };
        }
        return new Promise<void>(() => undefined);
      },
    });
    renderBanner();
    await user.click(restartButton());
    await screen.findByText("Couldn't install the new version.");

    await user.click(restartButton());

    expect(await screen.findByText('GitThreads 0.1.1 is ready.')).toBeInTheDocument();
    expect(screen.queryByText("Couldn't install the new version.")).not.toBeInTheDocument();
  });
});
