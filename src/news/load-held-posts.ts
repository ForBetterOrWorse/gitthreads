import { focusWithRing } from '../hooks/focus-pane';
import { useNewsStore } from '../store/news-store';
import { useViewStore } from '../store/view-store';

function findRow(guid: string): HTMLElement | undefined {
  return Array.from(document.querySelectorAll<HTMLElement>('#news-list [data-item-key]')).find((row) => row.dataset.itemKey === guid);
}

/**
 * Shows the held posts in All posts, with the search and the source and label filters cleared, and moves focus to the newest
 * new post. The read filter stays, as it does for the inbox. Does nothing when no new post is held.
 */
export function loadHeldPosts() {
  const news = useNewsStore.getState();
  const firstGuid = news.newPostGuids()[0];
  if (firstGuid === undefined) {
    return;
  }
  news.showHeld();
  const view = useViewStore.getState();
  view.setNewsScope(null);
  view.setNewsQuery('');
  view.setNewsFilters({ sources: [], readStates: view.news.filters.readStates, labels: [] });
  // Makes the list render the row even when it is scrolled out of view.
  view.setNewsFocusedId(firstGuid);
  requestAnimationFrame(() => focusWithRing(findRow(firstGuid)));
}
