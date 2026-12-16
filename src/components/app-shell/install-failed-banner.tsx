import { Banner } from '@primer/react';
import { platform } from '@tauri-apps/plugin-os';
import { useAppUpdateStore } from '../../store/app-update-store';
import { FAILED_DESCRIPTION_MACOS, FAILED_DESCRIPTION_OTHER, FAILED_TITLE } from '../app-update/update-messages';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { BannerSlot } from './banner-slot';

type InstallFailedBannerProps = {
  /** Called after the banner is dismissed, so focus lands somewhere stable. */
  onDismissed: () => void;
};

/**
 * Says that installing the new version failed. The press came from the account menu, which closes, so no control
 * stays on screen to hold the result.
 */
export function InstallFailedBanner({ onDismissed }: InstallFailedBannerProps) {
  const installFailures = useAppUpdateStore((state) => state.installFailures);
  const installing = useAppUpdateStore((state) => state.installing);
  const restartToUpdate = useAppUpdateStore((state) => state.restartToUpdate);
  const dismissInstallFailed = useAppUpdateStore((state) => state.dismissInstallFailed);

  const description = platform() === 'macos' ? FAILED_DESCRIPTION_MACOS : FAILED_DESCRIPTION_OTHER;
  const text = installFailures > 0 ? `${FAILED_TITLE} ${description}` : null;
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
          variant="critical"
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
