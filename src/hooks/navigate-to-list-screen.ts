import { focusPane } from './focus-pane';
import { useChangelogStore } from '../store/changelog-store';
import { useViewStore } from '../store/view-store';

export type ListScreen = 'inbox' | 'changelog';

export function navigateToListScreen(screen: ListScreen) {
  if (useViewStore.getState().screen === screen) {
    return;
  }
  if (screen === 'changelog') {
    useChangelogStore.getState().open();
  } else {
    useViewStore.getState().closeChangelog();
  }
  requestAnimationFrame(() => focusPane('navigation'));
}
