import type { AlertClicked } from '../ipc/bindings/AlertClicked';
import { useInboxStore } from '../store/inbox-store';
import { usePreferencesStore } from '../store/preferences-store';
import { NO_FILTERS, useViewStore, type NavKey } from '../store/view-store';
import { homeNav } from './home-of';
import { openItem } from './open-item';
import { hasReminder } from './reminder-state';
import { itemKey, selectItems } from './select-items';
import { shownCategories } from './sidebar-rows';

/**
 * Shows what a clicked desktop alert points at: its item in the list it belongs to, or Inbox for a summary or an item that is gone.
 * Alerts ignore the sidebar switches, so the thread of an alert for an Off category opens whole in Inbox.
 * A reminder alert points at the Reminders list while its reminder, or for a summary any reminder, is still there.
 */
export function handleAlertClick({ target }: AlertClicked) {
  const view = useViewStore.getState();
  useViewStore.setState({ screen: 'inbox' });
  const inbox = useInboxStore.getState();
  inbox.showHeld();
  if (target.kind === 'reminder' && target.threadId === null && hasReminder(useInboxStore.getState().visibleThreads())) {
    // A search left over from before could hide the due threads the alert is about.
    view.setQuery('');
    view.setNav({ kind: 'reminders' });
    return;
  }
  if (target.kind === 'summary' || target.threadId === null) {
    view.setNav({ kind: 'inbox' });
    return;
  }
  const { threadId } = target;
  const category = target.kind === 'thread' ? target.category : null;
  const { threads } = useInboxStore.getState();
  const thread = threads.find((candidate) => candidate.notificationIds.includes(threadId));
  if (thread === undefined) {
    view.setNav({ kind: 'inbox' });
    return;
  }
  const categories = shownCategories(usePreferencesStore.getState().sidebarRows);
  const itemCategory = category !== null && categories.includes(category) ? category : null;
  let nav: NavKey;
  if (target.kind === 'reminder' && thread.reminder !== null) {
    nav = { kind: 'reminders' };
  } else if (itemCategory !== null) {
    nav = { kind: 'attention', category: itemCategory };
  } else {
    nav = category === null ? homeNav(thread) : { kind: 'inbox' };
  }
  const key = itemKey(thread, itemCategory);
  const listed = selectItems(threads, { nav, filters: NO_FILTERS, query: '', scope: 'view', categories }).some((item) => item.key === key);
  if (!listed) {
    view.setNav({ kind: 'inbox' });
    return;
  }
  view.setQuery('');
  view.setNav(nav);
  openItem(key, 'key');
}
