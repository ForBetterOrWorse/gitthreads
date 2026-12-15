import { focusPane } from './focus-pane';
import { useNewsStore } from '../store/news-store';
import { useViewStore } from '../store/view-store';

export type ListScreen = 'inbox' | 'news';

export function navigateToListScreen(screen: ListScreen) {
  if (useViewStore.getState().screen === screen) {
    return;
  }
  if (screen === 'news') {
    useNewsStore.getState().open();
  } else {
    useViewStore.getState().closeNews();
  }
  requestAnimationFrame(() => focusPane('navigation'));
}
