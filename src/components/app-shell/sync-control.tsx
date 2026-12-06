import { SyncIcon } from '@primer/octicons-react';
import { IconButton, Spinner } from '@primer/react';
import type { Ref } from 'react';
import { refreshInbox } from '../../ipc/commands';
import { useInboxStore } from '../../store/inbox-store';
import { useSyncStore } from '../../store/sync-store';
import { formatTime } from './format-time';
import styles from './sync-control.module.css';

type SyncControlProps = {
  refreshRef: Ref<HTMLButtonElement>;
};

function unavailableReason(state: string | undefined, resumeAt: string | null): string | null {
  if (state === 'offline') {
    return 'Unavailable offline';
  }
  if (resumeAt !== null) {
    return `Paused until ${formatTime(resumeAt)}`;
  }
  return null;
}

function UpdatingIcon() {
  return <Spinner size="small" srText="Updating" />;
}

/**
 * The refresh button. While a check runs, a spinner takes the place of its icon. A press asks for the list to change, so it shows any
 * held changes at once, and Rust tags the check it starts so its changes show directly too.
 */
export function SyncControl({ refreshRef }: SyncControlProps) {
  // Only the state and the pause time, so a check that finishes with nothing new leaves the button as it is.
  const state = useSyncStore((store) => store.syncStatus?.state);
  const resumeAt = useSyncStore((store) => (store.syncStatus?.state === 'rateLimited' ? store.syncStatus.resumeAt : null));
  const reason = unavailableReason(state, resumeAt);
  const syncing = state === 'syncing';

  const description = syncing ? 'Checking for updates' : reason;

  function handleRefresh() {
    if (description === null) {
      useInboxStore.getState().showHeld();
      void refreshInbox().catch(() => undefined);
    }
  }

  return (
    <IconButton
      ref={refreshRef}
      icon={syncing ? UpdatingIcon : SyncIcon}
      aria-label="Refresh"
      description={description ?? undefined}
      aria-disabled={description !== null}
      variant="invisible"
      size="small"
      className={styles.control}
      onClick={handleRefresh}
    />
  );
}
