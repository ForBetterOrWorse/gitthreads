import { focusOpenedContent, type OpenInput } from '../hooks/focus-pane';
import type { Thread } from '../ipc/bindings/Thread';
import { useInboxStore } from '../store/inbox-store';
import { isSidebarRowOn, usePreferencesStore } from '../store/preferences-store';
import { NO_FILTERS, useViewStore, type NavKey } from '../store/view-store';
import { openItem } from './open-item';
import { ruleId } from './rule-id';
import { currentItems } from './run-triage-action';
import { selectItems, type ListItem } from './select-items';
import { shownCategories } from './sidebar-rows';

/** The list a thread of the snapshot opens in when the open list doesn't hold it: Inbox until it is Done, then the list its reminder or bookmark keeps it in. */
function listOf(thread: Thread): NavKey {
  if (!thread.isDone) {
    return { kind: 'inbox' };
  }
  return thread.reminder !== null ? { kind: 'reminders' } : { kind: 'bookmarked' };
}

/**
 * The user opens a thread a search returned: in the open list when that holds it, else in another list that does, or, for one no list
 * shows, in the conversation pane alone, with the list left as it is. A Done thread with neither a reminder nor a bookmark is in the
 * Done list while its sidebar row is On.
 */
export function openSearchResult(result: Thread, input: OpenInput) {
  useViewStore.setState({ screen: 'inbox' });
  useInboxStore.getState().showHeld();
  const view = useViewStore.getState();
  const isResult = (item: ListItem) => item.thread.rowKey === result.rowKey;
  const shown = currentItems().find(isResult);
  if (shown !== undefined) {
    openItem(shown.key, input);
    return;
  }
  const threads = useInboxStore.getState().visibleThreads();
  const thread = threads.find((candidate) => candidate.rowKey === result.rowKey);
  if (thread === undefined) {
    useInboxStore.setState({ openedThread: result });
    if (result.isDone && isSidebarRowOn(usePreferencesStore.getState().sidebarRows, ruleId('group', 'done'))) {
      view.setQuery('');
      view.setNav({ kind: 'done' });
      openItem(result.rowKey, input);
      return;
    }
    // Loading the held changes can take the focused row out of the list.
    if (!currentItems().some((item) => item.key === view.focusedId)) {
      view.setFocusedId(null);
    }
    view.setOpenId(result.rowKey);
    focusOpenedContent(input);
    return;
  }
  const categories = shownCategories(usePreferencesStore.getState().sidebarRows);
  const inOpenList = selectItems(threads, { nav: view.nav, filters: NO_FILTERS, query: '', scope: 'view', categories }).find(isResult);
  const nav = inOpenList === undefined ? listOf(thread) : view.nav;
  view.setQuery('');
  view.setNav(nav);
  // The read state filter survives `setNav`, and can hide the row.
  const { filters } = useViewStore.getState();
  if (!selectItems(threads, { nav, filters, query: '', scope: 'view', categories }).some(isResult)) {
    view.setFilters(NO_FILTERS);
  }
  openItem(inOpenList?.key ?? thread.rowKey, input);
}
