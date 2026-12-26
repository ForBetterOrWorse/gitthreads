import { focusOpenedContent, type OpenInput } from '../hooks/focus-pane';
import type { Thread } from '../ipc/bindings/Thread';
import { useInboxStore } from '../store/inbox-store';
import { isSidebarRowOn, usePreferencesStore } from '../store/preferences-store';
import { NO_FILTERS, useViewStore, type NavKey } from '../store/view-store';
import { openItem } from './open-item';
import { ruleId } from './rule-id';
import { currentItems } from './run-triage-action';
import { selectItems } from './select-items';

/** The list that shows a thread of the snapshot: Inbox until it is Done, then the list its reminder or bookmark keeps it in. */
function listOf(thread: Thread): NavKey {
  if (!thread.isDone) {
    return { kind: 'inbox' };
  }
  return thread.reminder !== null ? { kind: 'reminders' } : { kind: 'bookmarked' };
}

/**
 * The user opens a thread a search returned: in the list that shows it, or, for one no list shows, in the conversation pane alone,
 * with the list left as it is. A Done thread with neither a reminder nor a bookmark is in the Done list while its sidebar row is On.
 */
export function openSearchResult(result: Thread, input: OpenInput) {
  useViewStore.setState({ screen: 'inbox' });
  useInboxStore.getState().showHeld();
  const view = useViewStore.getState();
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
  const nav = listOf(thread);
  view.setQuery('');
  view.setNav(nav);
  // The read state filter carries over to the new list, where it can hide the row.
  const { filters } = useViewStore.getState();
  if (!selectItems(threads, { nav, filters, query: '', scope: 'view' }).some((item) => item.key === thread.rowKey)) {
    view.setFilters(NO_FILTERS);
  }
  openItem(thread.rowKey, input);
}
