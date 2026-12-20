import { Button } from '@primer/react';
import { loadHeldItems } from '../../inbox/load-held-items';
import { loadHeldPosts } from '../../news/load-held-posts';
import { useInboxStore } from '../../store/inbox-store';
import { useNewsStore } from '../../store/news-store';
import { useViewStore } from '../../store/view-store';
import styles from './footer-updates.module.css';

const MAX_COUNTED = 10;

function countLabel(count: number, noun: 'notification' | 'post'): string {
  const amount = count > MAX_COUNTED ? `${MAX_COUNTED}+` : String(count);
  return `${amount} new ${count === 1 ? noun : `${noun}s`}`;
}

function Dot() {
  return <span aria-hidden="true" className={styles.dot} />;
}

/**
 * A line above the account row that offers the held changes of the screen in view: new posts on the news screen, new
 * notifications elsewhere. Renders nothing while that screen has nothing held.
 */
export function FooterUpdates() {
  const inNews = useViewStore((state) => state.screen === 'news');
  const notifications = useInboxStore((state) => state.newItemCount());
  const posts = useNewsStore((state) => state.newPostGuids().length);
  const count = inNews ? posts : notifications;
  if (count === 0) {
    return null;
  }
  const label = countLabel(count, inNews ? 'post' : 'notification');
  return (
    <Button variant="invisible" size="small" leadingVisual={Dot} aria-label={`Load ${label}`} className={styles.button} onClick={inNews ? loadHeldPosts : loadHeldItems}>
      {label}
    </Button>
  );
}
