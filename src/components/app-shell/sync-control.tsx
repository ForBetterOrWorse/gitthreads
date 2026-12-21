import { SyncIcon } from '@primer/octicons-react';
import { IconButton, Spinner } from '@primer/react';
import type { Ref } from 'react';
import { refreshNews, refreshInbox } from '../../ipc/commands';
import { useGithubUnavailableReason } from '../../hooks/use-rate-limit-hold';
import { useInboxStore } from '../../store/inbox-store';
import { useNewsStore } from '../../store/news-store';
import { useSidebarCollapseStore } from '../../store/sidebar-collapse-store';
import { useSyncStore } from '../../store/sync-store';
import { useViewStore } from '../../store/view-store';
import styles from './sync-control.module.css';

type SyncControlProps = {
  refreshRef: Ref<HTMLButtonElement>;
};

function UpdatingIcon() {
  return <Spinner size="small" srText="Updating" />;
}

/**
 * The refresh button. While a check runs, a spinner takes the place of its icon. A press asks for the list to change, so it shows any
 * held changes at once, and Rust tags the check it starts so its changes show directly too.
 */
export function SyncControl({ refreshRef }: SyncControlProps) {
  // Only the state, so a check that finishes with nothing new leaves the button as it is.
  const syncing = useSyncStore((store) => store.syncStatus?.state === 'syncing');
  const reason = useGithubUnavailableReason();
  // Beside the button in the collapsed sidebar's column, where below would cover the next control.
  const tooltipDirection = useSidebarCollapseStore((state) => (state.collapsed ? 'e' : undefined));
  const inNews = useViewStore((state) => state.screen === 'news');

  const offline = useSyncStore((store) => store.syncStatus?.state === 'offline');

  // The changelog feed needs no sign-in, so an inbox sync or a GitHub rate limit doesn't block it.
  const description = inNews ? (offline ? reason : null) : syncing ? 'Checking for new notifications' : reason;

  function handleRefresh() {
    if (description !== null) {
      return;
    }
    if (inNews) {
      useNewsStore.getState().showHeld();
      void refreshNews().catch(() => undefined);
    } else {
      useInboxStore.getState().showHeld();
      void refreshInbox().catch(() => undefined);
    }
  }

  return (
    <IconButton
      ref={refreshRef}
      icon={syncing && !inNews ? UpdatingIcon : SyncIcon}
      aria-label="Refresh"
      description={description ?? undefined}
      tooltipDirection={tooltipDirection}
      aria-disabled={description !== null}
      variant="invisible"
      size="small"
      className={styles.control}
      onClick={handleRefresh}
    />
  );
}
