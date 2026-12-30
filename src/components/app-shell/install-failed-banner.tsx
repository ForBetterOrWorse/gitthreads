import { Banner } from '@primer/react';
import { platform } from '@tauri-apps/plugin-os';
import { useAppUpdateStore } from '../../store/app-update-store';
import type { InstallFailure } from '../../store/app-update-store';
import { DOWNLOAD_FAILED, FAILED_DESCRIPTION_MACOS, FAILED_DESCRIPTION_OTHER, FAILED_TITLE, OFFLINE_DOWNLOAD } from '../app-update/update-messages';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { BannerSlot } from './banner-slot';

function failureText(failure: InstallFailure): string {
  switch (failure) {
    case 'installFailed':
      return `${FAILED_TITLE} ${platform() === 'macos' ? FAILED_DESCRIPTION_MACOS : FAILED_DESCRIPTION_OTHER}`;
    case 'offline':
      return OFFLINE_DOWNLOAD;
    case 'downloadFailed':
      return DOWNLOAD_FAILED;
  }
}

type InstallFailedBannerProps = {
  /** Called after the banner is dismissed, so focus lands somewhere stable. */
  onDismissed: () => void;
};

/**
 * Says why Restart to update didn't install the new version. A press in the account menu closes the menu, so no control stays
 * on screen to hold the result. A press on the About page shows the same banner.
 */
export function InstallFailedBanner({ onDismissed }: InstallFailedBannerProps) {
  const installFailures = useAppUpdateStore((state) => state.installFailures);
  const lastInstallFailure = useAppUpdateStore((state) => state.lastInstallFailure);
  const installing = useAppUpdateStore((state) => state.installing);
  const restartToUpdate = useAppUpdateStore((state) => state.restartToUpdate);
  const dismissInstallFailed = useAppUpdateStore((state) => state.dismissInstallFailed);

  const text = installFailures > 0 ? failureText(lastInstallFailure) : null;
  // The banner stays up through Try again, so the count tells each failure apart and announces it.
  useAnnounceOnShow(text, { key: installFailures });

  function handleDismiss() {
    dismissInstallFailed();
    onDismissed();
  }

  return (
    <BannerSlot>
      {text ? (
        <Banner
          title={FAILED_TITLE}
          hideTitle
          variant={lastInstallFailure === 'offline' ? 'warning' : 'critical'}
          flush
          onDismiss={handleDismiss}
          primaryAction={
            <Banner.PrimaryAction loading={installing} loadingAnnouncement="Installing the new version" onClick={() => void restartToUpdate()}>
              Try again
            </Banner.PrimaryAction>
          }
        >
          <Banner.Description>{text}</Banner.Description>
        </Banner>
      ) : null}
    </BannerSlot>
  );
}
