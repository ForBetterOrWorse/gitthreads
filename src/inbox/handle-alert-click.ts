import { focusWithRing } from '../hooks/focus-pane';
import type { AlertClicked } from '../ipc/bindings/AlertClicked';
import { useInboxStore } from '../store/inbox-store';
import { NO_FILTERS, useViewStore, type NavKey } from '../store/view-store';
import { homeNav } from './home-of';
import { findRow } from './load-held-items';
import { itemKey, selectItems } from './select-items';

/** Shows what a clicked desktop alert points at: its item in the list it belongs to, or Inbox for a summary or an item that is gone. */
export function handleAlertClick({ target }: AlertClicked) {
  const view = useViewStore.getState();
  useViewStore.setState({ screen: 'inbox' });
  const inbox = useInboxStore.getState();
  inbox.showHeld();
  if (target.kind === 'summary') {
    view.setNav({ kind: 'inbox' });
    return;
  }
  const { threads } = useInboxStore.getState();
  const thread = threads.find((candidate) => candidate.id === target.threadId);
  if (thread === undefined) {
    view.setNav({ kind: 'inbox' });
    return;
  }
  const nav: NavKey = target.category === null ? homeNav(thread) : { kind: 'attention', category: target.category };
  const key = itemKey(thread.id, target.category);
  const listed = selectItems(threads, { nav, filters: NO_FILTERS, query: '', scope: 'view' }).some((item) => item.key === key);
  if (!listed) {
    view.setNav({ kind: 'inbox' });
    return;
  }
  view.setQuery('');
  view.setNav(nav);
  view.setOpenId(key);
  view.setFocusedId(key);
  requestAnimationFrame(() => focusWithRing(findRow(key)));
}
