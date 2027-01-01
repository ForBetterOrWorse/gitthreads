import { Avatar, Label } from '@primer/react';
import type { ConversationItem } from '../../ipc/bindings/ConversationItem';
import type { ConversationAuthor } from '../../ipc/bindings/ConversationAuthor';
import type { Segment } from './collapse-to-events';
import { Link } from '../link';
import { sizedAvatarUrl } from '../sized-avatar-url';
import styles from './conversation-timeline.module.css';

export const GHOST: ConversationAuthor = { login: 'ghost', avatarUrl: 'https://github.com/ghost.png', isBot: false, association: null };

const NEW_DIVIDER_TEXT = 'New since you last read';

export function NewDivider({ label = NEW_DIVIDER_TEXT }: { label?: string }) {
  return (
    <div role="separator" aria-label={label} className={styles.newDivider}>
      {label}
    </div>
  );
}

export function segmentKey(segment: Segment): string {
  switch (segment.kind) {
    case 'shown':
      return segment.item.id;
    case 'hidden':
      return `hidden:${segment.items[0].id}`;
    case 'unavailable':
      return `unavailable:${segment.event.id}`;
  }
}

export type Expansion = {
  onExpand: (firstId: string) => void;
  /** The first item of the run expanded last. It takes focus, since the Load more button that held it is gone. */
  focusId: string | null;
};

export function focusProps(id: string, focusId: string | null) {
  return { 'data-item-id': id, tabIndex: id === focusId ? -1 : undefined };
}

export const UNAVAILABLE_TEXT = 'This activity is no longer available.';

/** GitHub's centered "N hidden items" box on a line across the timeline, with Load more under the count. */
export function HiddenRun({ items, onExpand }: { items: ConversationItem[]; onExpand: (firstId: string) => void }) {
  return (
    <div className={styles.hiddenRun}>
      <div className={styles.hiddenBox}>
        <span>{items.length === 1 ? '1 hidden item' : `${items.length} hidden items`}</span>
        <Link variant="standalone" as="button" onClick={() => onExpand(items[0].id)}>
          Load more
        </Link>
      </div>
    </div>
  );
}

/** The login of whoever wrote a post or caused an event, with GitHub's bot label after a GitHub App account. */
export function AccountName({ login, isBot }: Pick<ConversationAuthor, 'login' | 'isBot'>) {
  return (
    <>
      <span className={styles.identity}>{login}</span>
      {isBot && (
        <>
          {' '}
          <Label variant="secondary">Bot</Label>
        </>
      )}
    </>
  );
}

/** The avatar before a login in a line of text. The login names the person, so the image has no text of its own. */
export function EventAvatar({ url }: { url: string | null }) {
  return url === null ? null : <Avatar loading="lazy" className={styles.eventAvatar} src={sizedAvatarUrl(url)} size={20} alt="" />;
}
