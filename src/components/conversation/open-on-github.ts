import { isWholeThread } from '../../inbox/home-of';
import { parseItemKey } from '../../inbox/select-items';
import type { LinkTarget } from '../../ipc/bindings/LinkTarget';
import type { Thread } from '../../ipc/bindings/Thread';
import { copyGithubLink, openOnGithub } from '../../ipc/commands';
import { useInboxStore } from '../../store/inbox-store';
import { reportLinkCopy } from '../copy-notice/copy-notice';
import { useViewStore } from '../../store/view-store';

/** The anchor that places the page at the first new event: the open thread's captured divider anchor, else the thread's own `newSince` time while it is unread, else `null`. */
function newSinceFor(thread: Thread): string | null {
  const { dividerSince } = useViewStore.getState();
  if (dividerSince?.rowKey === thread.rowKey) {
    return dividerSince.since?.time ?? null;
  }
  return thread.unread ? (thread.newSince?.time ?? null) : null;
}

/** The thread the link is for, and what it opens: an event item's first event, else the thread at its first new comment. */
function linkFor(key: string): { threadId: string; target: LinkTarget } {
  const { rowKey, category } = parseItemKey(key);
  const thread = useInboxStore
    .getState()
    .lookupThreads()
    .find((candidate) => candidate.rowKey === rowKey);
  if (thread === undefined) {
    throw new Error(`No row ${rowKey} in the inbox`);
  }
  const target: LinkTarget = category !== null && !isWholeThread(category) ? { kind: 'item', category } : { kind: 'thread', newSince: newSinceFor(thread) };
  return { threadId: thread.id, target };
}

/** Opens the item's page in the browser. */
export function openItemOnGithub(key: string): void {
  const { threadId, target } = linkFor(key);
  void openOnGithub(threadId, target);
}

/** Opens a thread's page by its notification id, for a thread the inbox may not list anymore. */
export function openThreadOnGithub(threadId: string): void {
  void openOnGithub(threadId, { kind: 'thread', newSince: null });
}

/** Copies the link `openItemOnGithub` opens. */
export function copyItemLink(key: string): void {
  const { threadId, target } = linkFor(key);
  reportLinkCopy(copyGithubLink(threadId, target));
}

/** Opens each item's page in the browser, once per item. */
export function openItemsOnGithub(keys: string[]): void {
  for (const key of new Set(keys)) {
    openItemOnGithub(key);
  }
}
