import { isWholeThread } from '../../inbox/home-of';
import { parseItemKey } from '../../inbox/select-items';
import type { LinkTarget } from '../../ipc/bindings/LinkTarget';
import { getThreadLink, openOnGithub } from '../../ipc/commands';
import { useInboxStore } from '../../store/inbox-store';
import { useViewStore } from '../../store/view-store';

/** Shows the conversation pane's banner for a link that would not open, with the address to copy when it is known. */
export function showOpenFailure(address: string | null): void {
  useViewStore.getState().setLinkFailure({ address: address || null });
}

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

/** Opens the item's page in the browser. A failure offers the page's address to copy. */
export function openItemOnGithub(key: string): void {
  const { threadId } = parseItemKey(key);
  const target = targetFor(key);
  openOnGithub(threadId, target).catch(() => {
    getThreadLink(threadId, target).then(showOpenFailure, () => showOpenFailure(null));
  });
}

/** Opens each item's page in the browser, once per item. A failure on any of them shows the banner without an address, since no single address stands for the batch. */
export function openItemsOnGithub(keys: string[]): void {
  const unique = [...new Set(keys)];
  if (unique.length === 1) {
    openItemOnGithub(unique[0]);
    return;
  }
  void Promise.allSettled(unique.map((key) => openOnGithub(parseItemKey(key).threadId, targetFor(key)))).then((results) => {
    if (results.some((result) => result.status === 'rejected')) {
      showOpenFailure(null);
    }
  });
}
