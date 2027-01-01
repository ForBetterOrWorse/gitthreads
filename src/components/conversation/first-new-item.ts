import type { ConversationItem } from '../../ipc/bindings/ConversationItem';
import type { NewSince } from '../../ipc/bindings/NewSince';
import { isEntry } from './collapse-to-events';

/** The login of who wrote the item or caused the event. */
function actorOf(item: ConversationItem): string | null {
  return item.type === 'event' ? item.actor : (item.author?.login ?? null);
}

/**
 * Returns the id of the first item new to the reader (`login`), in reading order: one created after the read time, or a commit that follows
 * the head commit the reader had seen, whatever its date. Replies and review comments count, and what the reader did does not. After a force
 * push that commit may be gone, and only dates decide.
 */
export function firstNewItemId(items: ConversationItem[], newSince: NewSince | null, login: string | null): string | null {
  if (newSince === null) {
    return null;
  }
  const since = Date.parse(newSince.time);
  let pastSeenHead = false;
  for (const item of items) {
    const isOwn = login !== null && actorOf(item) === login;
    if (!isOwn && (Date.parse(item.createdAt) > since || (pastSeenHead && item.type === 'commit'))) {
      return item.id;
    }
    if (item.type === 'commit' && newSince.headOid?.startsWith(item.abbreviatedOid)) {
      pastSeenHead = true;
    }
    const nested = isEntry(item) ? firstNewItemId(item.children, newSince, login) : null;
    if (nested !== null) {
      return nested;
    }
  }
  return null;
}
