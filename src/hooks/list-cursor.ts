import { selectionMessage, announce } from '../components/live-region/announce';
import { currentItems } from '../inbox/run-triage-action';
import { selectPosts } from '../news/select-posts';
import { useNewsStore } from '../store/news-store';
import { useViewStore } from '../store/view-store';

/** One screen's list position: the ids in view, the selection, the focused row, and the open item. */
export type ListCursor = {
  /** Ids in list order, after search and filters. */
  ids: string[];
  selection: ReadonlySet<string>;
  focusedId: string | null;
  openId: string | null;
  setSelection: (selection: Set<string>) => void;
};

export function inboxCursor(): ListCursor {
  const { selection, focusedId, openId, setSelection } = useViewStore.getState();
  return { ids: currentItems().map((item) => item.key), selection, focusedId, openId, setSelection };
}

export function newsCursor(): ListCursor {
  const view = useViewStore.getState();
  const { selection, focusedId, openId } = view.news;
  const ids = selectPosts(useNewsStore.getState().posts, view.news).map((post) => post.guid);
  return { ids, selection, focusedId, openId, setSelection: view.setNewsSelection };
}

/** The one id `x` toggles: in the content pane the open item, else the focused row, else the open item. Null when it is not in view. */
export function targetId(cursor: ListCursor, inPane: boolean): string | null {
  const id = inPane ? cursor.openId : (cursor.focusedId ?? cursor.openId);
  return id !== null && cursor.ids.includes(id) ? id : null;
}

/** The ids a triage key acts on: in the content pane the open item; else the selection in list order; else `targetId`. */
export function targetIds(cursor: ListCursor, inPane: boolean): string[] {
  if (!inPane) {
    const selected = cursor.ids.filter((id) => cursor.selection.has(id));
    if (selected.length > 0) {
      return selected;
    }
  }
  const id = targetId(cursor, inPane);
  return id === null ? [] : [id];
}

/** Toggles the id, stores the set, and announces the count in view. */
export function toggleSelected(cursor: ListCursor, id: string): void {
  const next = new Set(cursor.selection);
  if (!next.delete(id)) {
    next.add(id);
  }
  cursor.setSelection(next);
  announce(selectionMessage(cursor.ids.filter((entry) => next.has(entry)).length));
}

/** Clears a non-empty selection and announces it. Returns whether there was a selection to clear. */
export function clearSelection(cursor: ListCursor): boolean {
  if (cursor.selection.size === 0) {
    return false;
  }
  cursor.setSelection(new Set());
  announce(selectionMessage(0));
  return true;
}
