import { Banner } from '@primer/react';
import { useViewStore } from '../../store/view-store';
import { focusPane } from '../../hooks/focus-pane';
import { BannerSlot } from '../app-shell/banner-slot';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { OPEN_LINK_FAILED_IN_APP_TITLE, OPEN_LINK_FAILED_TEXT, OpenLinkFallback } from '../sign-in/open-link-fallback';

/** The link the browser would not open, at the top of the conversation pane, with the address to copy when it is known. */
export function LinkFailureBanner() {
  const linkFailure = useViewStore((state) => state.linkFailure);

  function handleDismiss() {
    useViewStore.getState().setLinkFailure(null);
    focusPane('conversation');
  }

  const text = linkFailure === null ? null : linkFailure.address === null ? OPEN_LINK_FAILED_IN_APP_TITLE : `${OPEN_LINK_FAILED_IN_APP_TITLE} ${OPEN_LINK_FAILED_TEXT}`;
  // The control that failed is elsewhere, so the banner announces itself and leaves focus alone. Each failure is a new object.
  useAnnounceOnShow(text, { key: linkFailure });

  function renderBanner() {
    if (linkFailure === null) {
      return null;
    }
    if (linkFailure.address === null) {
      return <Banner title={OPEN_LINK_FAILED_IN_APP_TITLE} variant="warning" flush onDismiss={handleDismiss} />;
    }
    return <OpenLinkFallback address={linkFailure.address} onDismiss={handleDismiss} />;
  }

  return <BannerSlot>{renderBanner()}</BannerSlot>;
}
