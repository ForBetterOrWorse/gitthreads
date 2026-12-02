import { Banner } from '@primer/react';
import { platform } from '@tauri-apps/plugin-os';
import { useState } from 'react';
import type { AppUpdateError } from '../../ipc/bindings/AppUpdateError';
import { restartToUpdate } from '../../ipc/commands';
import { useAppUpdateStore } from '../../store/app-update-store';
import { BannerSlot } from '../app-shell/banner-slot';
import { announce } from '../live-region/announce';

export const FAILED_TITLE = "Couldn't install the new version.";
export const FAILED_DESCRIPTION_MACOS = 'Check that GitThreads is in your Applications folder, and enter your password if your Mac asks for it.';
export const FAILED_DESCRIPTION_OTHER = 'Try again, and enter a password if your computer asks for one.';
export const PASSWORD_DESCRIPTION = 'Your computer will ask for a password to install it.';

/** The banner at the top of the Settings page while a new version is downloaded and ready. */
export function UpdateBanner() {
  const ready = useAppUpdateStore((state) => state.appUpdate?.ready ?? null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function handleRestart() {
    setFailed(false);
    setPending(true);
    try {
      await restartToUpdate();
    } catch (error) {
      setPending(false);
      // `notReady` means an earlier call is still installing, so the screen stays as it is.
      if ((error as AppUpdateError).kind === 'installFailed') {
        setFailed(true);
        announce(`${FAILED_TITLE} ${failedDescription()}`);
      }
    }
  }

  function failedDescription() {
    return platform() === 'macos' ? FAILED_DESCRIPTION_MACOS : FAILED_DESCRIPTION_OTHER;
  }

  return (
    <BannerSlot>
      {ready ? (
        <Banner
          title={failed ? FAILED_TITLE : `GitThreads ${ready.version} is ready.`}
          variant={failed ? 'critical' : 'info'}
          primaryAction={
            <Banner.PrimaryAction loading={pending} loadingAnnouncement="Installing the new version" onClick={() => void handleRestart()}>
              Restart to update
            </Banner.PrimaryAction>
          }
        >
          {failed ? <Banner.Description>{failedDescription()}</Banner.Description> : null}
          {!failed && !ready.installsOnQuit ? <Banner.Description>{PASSWORD_DESCRIPTION}</Banner.Description> : null}
        </Banner>
      ) : null}
    </BannerSlot>
  );
}
