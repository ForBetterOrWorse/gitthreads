import { Button } from '@primer/react';
import { loadHeldItems } from '../../inbox/load-held-items';
import { useInboxStore } from '../../store/inbox-store';
import { useViewStore } from '../../store/view-store';
import styles from './inbox-updates.module.css';

const MAX_COUNTED = 10;

function countLabel(count: number): string {
  const amount = count > MAX_COUNTED ? `${MAX_COUNTED}+` : String(count);
  return `${amount} new ${count === 1 ? 'notification' : 'notifications'}`;
}

function Dot() {
  return <span aria-hidden="true" className={styles.dot} />;
}

/** The held items are in the inbox, so loading them also leaves the changelog. */
function loadAndShowInbox() {
  useViewStore.getState().closeChangelog();
  loadHeldItems();
}

/** A line above the account row that offers the held sync changes. Renders nothing while nothing is held. */
export function InboxUpdates() {
  const count = useInboxStore((state) => state.newItemCount());
  if (count === 0) {
    return null;
  }
  const label = countLabel(count);
  return (
    <Button variant="invisible" size="small" leadingVisual={Dot} aria-label={`Load ${label}`} className={styles.button} onClick={loadAndShowInbox}>
      {label}
    </Button>
  );
}
