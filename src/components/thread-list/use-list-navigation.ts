import { useCallback, useEffect, useRef, type KeyboardEvent } from 'react';
import { focusAfterLastInput, focusWithRing, type OpenInput } from '../../hooks/focus-pane';
import { announce, selectionMessage } from '../live-region/announce';

type ListVirtualizer = { scrollToIndex: (index: number, options?: { align: 'auto' }) => void };

type ListNavigationOptions = {
  /** The ids in list order. */
  ids: string[];
  virtualizer: ListVirtualizer;
  focusedId: string | null;
  setFocusedId: (id: string | null) => void;
  /** Opens the item. The list calls it with `'key'` for Enter. */
  open: (id: string, input: OpenInput) => void;
  selection: ReadonlySet<string>;
  setSelection: (selection: Set<string>) => void;
};

/** Keyboard movement, opening, and selection for a list of rows that carry `data-item-key`. */
export function useListNavigation({ ids, virtualizer, focusedId, setFocusedId, open, selection, setSelection }: ListNavigationOptions) {
  const rowElements = useRef(new Map<string, HTMLElement>());
  // Whether to focus the focused row after the next render, and whether a key moved it there or it follows the last input (a row left).
  const focusAfterRender = useRef<false | 'key' | 'lastInput'>(false);
  const anchorId = useRef<string | null>(null);
  // The latest selection, so a toggle right after another one builds on it.
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  // The latest focused id, so a focus event right after a key press sees the move.
  const focusedIdRef = useRef(focusedId);
  focusedIdRef.current = focusedId;

  const focusedIndex = focusedId === null ? -1 : ids.indexOf(focusedId);
  const tabbableId = focusedIndex >= 0 ? focusedId : (ids[0] ?? null);
  const allSelected = ids.length > 0 && ids.every((id) => selection.has(id));

  useEffect(() => {
    if (focusAfterRender.current && focusedId !== null) {
      const focus = focusAfterRender.current === 'key' ? focusWithRing : focusAfterLastInput;
      focusAfterRender.current = false;
      focus(rowElements.current.get(focusedId), { preventScroll: true });
    }
  }, [focusedId]);

  const registerRow = useCallback((id: string, element: HTMLElement | null) => {
    if (element) {
      rowElements.current.set(id, element);
    } else {
      rowElements.current.delete(id);
    }
  }, []);

  /** Focuses the focused row once the render that moved focus has run, with a ring only if the user's last input was a key. */
  function focusRowAfterRender() {
    focusAfterRender.current = 'lastInput';
  }

  /** The row that takes the tab stop, if it is rendered. */
  function tabbableRow(): HTMLElement | undefined {
    return tabbableId === null ? undefined : rowElements.current.get(tabbableId);
  }

  /**
   * Left and Right walk the row's stops: the row, then its controls in order, without wrapping.
   * The controls stay out of the Tab order, so the list is one tab stop.
   */
  function moveWithinRow(row: HTMLElement, target: HTMLElement, step: number) {
    const stops = [row, ...row.querySelectorAll<HTMLElement>('input, button')];
    const next = stops[stops.indexOf(target) + step];
    if (next === row) {
      focusWithRing(row);
    } else {
      next?.focus();
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const row = event.currentTarget;
    const target = event.target as HTMLElement;
    const id = row.dataset.itemKey;
    // A key in the row's action menu bubbles here through React's tree, though the menu renders outside the row. Primer's menu button takes Up and Down to open its menu.
    if (id === undefined || !row.contains(target) || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault();
      moveWithinRow(row, target, event.key === 'ArrowRight' ? 1 : -1);
      return;
    }
    const current = ids.indexOf(id);
    if (event.key === 'Enter') {
      // Enter on a control activates the control.
      if (target !== row) {
        return;
      }
      event.preventDefault();
      open(id, 'key');
      return;
    }
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step === 0) {
      return;
    }
    event.preventDefault();
    const next = Math.min(Math.max(current + step, 0), ids.length - 1);
    focusAfterRender.current = 'key';
    focusedIdRef.current = ids[next];
    setFocusedId(ids[next]);
    virtualizer.scrollToIndex(next, { align: 'auto' });
    if (ids[next] === id) {
      focusAfterRender.current = false;
    }
  }

  /** Records that a row took DOM focus. */
  function handleFocusRow(id: string) {
    if (focusedIdRef.current !== id) {
      focusedIdRef.current = id;
      setFocusedId(id);
    }
  }

  // Items hidden by a filter or search stay selected but are not counted.
  function countInView(set: ReadonlySet<string>): number {
    return ids.filter((id) => set.has(id)).length;
  }

  function commitSelection(next: Set<string>) {
    selectionRef.current = next;
    setSelection(next);
    const count = countInView(next);
    announce(selectionMessage(count));
  }

  function handleToggleSelect(id: string, range: boolean) {
    const next = new Set(selectionRef.current);
    const anchorIndex = anchorId.current === null ? -1 : ids.indexOf(anchorId.current);
    if (range && anchorIndex >= 0) {
      const index = ids.indexOf(id);
      for (let position = Math.min(anchorIndex, index); position <= Math.max(anchorIndex, index); position += 1) {
        next.add(ids[position]);
      }
    } else if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    anchorId.current = id;
    commitSelection(next);
  }

  function handleToggleAll() {
    commitSelection(allSelected ? new Set() : new Set(ids));
  }

  return { handleKeyDown, handleFocusRow, handleToggleSelect, handleToggleAll, allSelected, countInView, registerRow, tabbableId, tabbableRow, focusRowAfterRender };
}
