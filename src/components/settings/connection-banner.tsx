import { Banner } from '@primer/react';
import { useOfflineCause } from '../../hooks/use-offline-cause';
import { useShownRateLimit } from '../../hooks/use-rate-limit-hold';
import { useSyncStore } from '../../store/sync-store';
import { BannerSlot } from '../app-shell/banner-slot';
import { describeSettingsConnection } from '../feedback/github-errors';

/**
 * The Settings page's banner while the app is offline or rate limited. The inbox screen stays mounted behind Settings, so its banner
 * already announced the change to screen readers.
 */
export function ConnectionBanner() {
  const offline = useSyncStore((store) => store.syncStatus?.state === 'offline');
  const offlineCause = useOfflineCause();
  const notice = describeSettingsConnection(offline ? offlineCause : null, useShownRateLimit());

  return (
    <BannerSlot>
      {notice ? (
        <Banner title={notice.title} hideTitle variant="warning">
          <Banner.Description>{notice.text}</Banner.Description>
        </Banner>
      ) : null}
    </BannerSlot>
  );
}
