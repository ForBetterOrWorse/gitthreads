import { focusOpenedContent, type OpenInput } from '../hooks/focus-pane';
import { useInboxStore } from '../store/inbox-store';
import { useViewStore } from '../store/view-store';
import { reminderState } from './reminder-state';
import { parseItemKey } from './select-items';

/**
 * The user opens a list item, from its row or an alert, which also marks a due reminder as seen. A thread that is only on screen
 * doesn't count: a reminder that comes due while it is open stays due until the user opens it again.
 */
export function openItem(key: string, input: OpenInput) {
  const view = useViewStore.getState();
  const { rowKey } = parseItemKey(key);
  const inbox = useInboxStore.getState();
  // A row only the Done list has goes when the list does, or when a sync returns the thread to Inbox, so the pane keeps its own.
  if (!inbox.threads.some((thread) => thread.rowKey === rowKey)) {
    useInboxStore.setState({ openedThread: inbox.lookupThreads().find((thread) => thread.rowKey === rowKey) ?? null });
  }
  view.setOpenId(key);
  view.setFocusedId(key);
  focusOpenedContent(input);
  const reminder = inbox.visibleThreads().find((thread) => thread.rowKey === rowKey)?.reminder;
  if (reminder && reminderState(reminder) === 'due') {
    void inbox.markReminderSeen(rowKey);
  }
}
