import { focusWithRing } from '../hooks/focus-pane';
import { useNewsStore } from '../store/news-store';
import { useViewStore } from '../store/view-store';

function findRow(guid: string): HTMLElement | undefined {
  return Array.from(document.querySelectorAll<HTMLElement>('#news-list [data-item-key]')).find((row) => row.dataset.itemKey === guid);
}

/**
 * Shows the held posts in the All group of the newest new post's source, with the search and label filters cleared, and moves
 * focus to that post. The read filter stays, as it does for the inbox. Does nothing when no new post is held.
 */
export function loadHeldPosts() {
  const news = useNewsStore.getState();
  const firstGuid = news.newPostGuids()[0];
  const first = news.incoming?.find((post) => post.guid === firstGuid);
  if (first === undefined) {
    return;
  }
  news.showHeld();
  const view = useViewStore.getState();
  view.setNewsScope(first.source, null);
  view.setNewsQuery('');
  view.setNewsFilters({ ...view.news.filters, labels: [] });
  // Makes the list render the row even when it is scrolled out of view.
  view.setNewsFocusedId(firstGuid);
  requestAnimationFrame(() => focusWithRing(findRow(firstGuid)));
}
