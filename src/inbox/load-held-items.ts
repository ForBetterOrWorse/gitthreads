import { focusWithRing } from '../hooks/focus-pane';
import { useInboxStore } from '../store/inbox-store';
import { useViewStore } from '../store/view-store';

export function findRow(key: string): HTMLElement | undefined {
  return Array.from(document.querySelectorAll<HTMLElement>('#thread-list [data-item-key]')).find((row) => row.dataset.itemKey === key);
}

/**
 * Shows the held sync changes in the Inbox with the search cleared and moves focus to the first new item.
 * Does nothing when nothing is held.
 */
export function loadHeldItems() {
  const inbox = useInboxStore.getState();
  const firstKey = inbox.newItemKeys()[0];
  if (firstKey === undefined) {
    return;
  }
  inbox.showHeld();
  const view = useViewStore.getState();
  view.setNav({ kind: 'inbox' });
  view.setQuery('');
  // Makes the list render the row even when it is scrolled out of view.
  view.setFocusedId(firstKey);
  requestAnimationFrame(() => focusWithRing(findRow(firstKey)));
}
