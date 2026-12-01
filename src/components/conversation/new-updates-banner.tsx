import { Banner } from '@primer/react';
import { focusPane } from '../../hooks/focus-pane';
import { useInboxStore } from '../../store/inbox-store';
import { BannerSlot } from '../app-shell/banner-slot';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';

const TITLE = 'This thread has new updates';

type NewUpdatesBannerProps = {
  /** The open thread, keyed so opening another thread with new updates announces again. */
  threadId: string;
  /** True while the open thread has new updates: an unread change a held sync brought. */
  shown: boolean;
};

/** Offers to load the open thread's new updates. Loading keeps the thread open. */
export function NewUpdatesBanner({ threadId, shown }: NewUpdatesBannerProps) {
  useAnnounceOnShow(shown ? TITLE : null, { key: threadId });

  function handleLoad() {
    useInboxStore.getState().showHeld();
    // The button leaves with the banner, so focus stays in the pane it was in.
    focusPane('conversation');
  }

  return <BannerSlot>{shown ? <Banner title={TITLE} variant="info" flush primaryAction={<Banner.PrimaryAction onClick={handleLoad}>Load</Banner.PrimaryAction>} /> : null}</BannerSlot>;
}
