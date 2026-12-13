import { Banner } from '@primer/react';
import { focusPane } from '../../hooks/focus-pane';
import { useInboxStore } from '../../store/inbox-store';
import { useViewStore } from '../../store/view-store';
import { BannerSlot } from '../app-shell/banner-slot';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';

const TITLE = 'This thread has new updates';

type NewUpdatesBannerProps = {
  /** The open thread, keyed so opening another thread with new updates announces again. */
  threadId: string;
  /** True while the open thread has new updates: an unread change a held sync brought. */
  shown: boolean;
};

/**
 * Offers to load the open thread's new updates. Loading keeps the thread open. When the user's Done or Read on this thread was refused
 * because of these updates, the banner turns into that warning, so the pane still shows one message about them.
 */
export function NewUpdatesBanner({ threadId, shown }: NewUpdatesBannerProps) {
  const holdId = useInboxStore((state) => state.holdId);
  const refusal = useViewStore((state) => state.newUpdatesRefusal);
  const refused = shown && refusal !== null && refusal.threadId === threadId && refusal.holdId === holdId ? refusal : null;
  useAnnounceOnShow(shown ? TITLE : null, { key: threadId });
  // Each refusal is a new object, so pressing Done again announces again.
  useAnnounceOnShow(refused?.message ?? null, { key: refused });

  function handleLoad() {
    useInboxStore.getState().showHeld();
    // The button leaves with the banner, so focus stays in the pane it was in.
    focusPane('conversation');
  }

  const load = <Banner.PrimaryAction onClick={handleLoad}>Load</Banner.PrimaryAction>;
  let banner = null;
  if (refused !== null) {
    banner = (
      <Banner title="Action not available" hideTitle variant="warning" flush primaryAction={load}>
        <Banner.Description>{refused.message}</Banner.Description>
      </Banner>
    );
  } else if (shown) {
    banner = <Banner title={TITLE} variant="info" flush primaryAction={load} />;
  }
  return <BannerSlot>{banner}</BannerSlot>;
}
