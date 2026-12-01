import { SyncIcon } from '@primer/octicons-react';
import { IconButton, Spinner } from '@primer/react';
import type { Ref } from 'react';
import type { SyncStatus } from '../../ipc/bindings/SyncStatus';
import { refreshInbox } from '../../ipc/commands';
import { useInboxStore } from '../../store/inbox-store';
import { formatTime } from './format-time';
import styles from './sync-control.module.css';

type SyncControlProps = {
  syncStatus: SyncStatus | null;
  refreshRef: Ref<HTMLButtonElement>;
};

function unavailableReason(syncStatus: SyncStatus | null): string | null {
  if (syncStatus?.state === 'offline') {
    return 'Unavailable offline';
  }
  if (syncStatus?.state === 'rateLimited') {
    return `Paused until ${formatTime(syncStatus.resumeAt)}`;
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
export function SyncControl({ syncStatus, refreshRef }: SyncControlProps) {
  const reason = unavailableReason(syncStatus);
  const syncing = syncStatus?.state === 'syncing';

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
