import { isWholeThread } from '../../inbox/home-of';
import { parseItemKey } from '../../inbox/select-items';
import type { LinkTarget } from '../../ipc/bindings/LinkTarget';
import { copyGithubLink, openOnGithub } from '../../ipc/commands';
import { useInboxStore } from '../../store/inbox-store';
import { reportLinkCopy } from '../copy-notice/copy-notice';
import { useViewStore } from '../../store/view-store';

/** The anchor that places the page at the first new event: the open thread's captured divider anchor, else the thread's own `newSince` while it is unread, else `null`. */
function newSinceFor(threadId: string): string | null {
  const { dividerSince } = useViewStore.getState();
  if (dividerSince?.threadId === threadId) {
    return dividerSince.since;
  }
  const thread = useInboxStore
    .getState()
    .visibleThreads()
    .find((candidate) => candidate.id === threadId);
  return thread?.unread ? thread.newSince : null;
}

/** What the link opens: an event item's first event, else the thread at its first new comment. */
function targetFor(key: string): LinkTarget {
  const { threadId, category } = parseItemKey(key);
  if (category !== null && !isWholeThread(category)) {
    return { kind: 'item', category };
  }
  return { kind: 'thread', newSince: newSinceFor(threadId) };
}

/** Opens the item's page in the browser. */
export function openItemOnGithub(key: string): void {
  void openOnGithub(parseItemKey(key).threadId, targetFor(key));
}

/** Copies the link `openItemOnGithub` opens. */
export function copyItemLink(key: string): void {
  reportLinkCopy(copyGithubLink(parseItemKey(key).threadId, targetFor(key)));
}

/** Opens each item's page in the browser, once per item. */
export function openItemsOnGithub(keys: string[]): void {
  for (const key of new Set(keys)) {
    openItemOnGithub(key);
  }
}
