import { useCallback, useEffect, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { focusAfterLastInput, focusWithRing, type OpenInput } from '../../hooks/focus-pane';
import { announce, selectionMessage } from '../live-region/announce';

type ListVirtualizer = { scrollToIndex: (index: number, options?: { align: 'auto' }) => void };

type ListNavigationOptions = {
  /** The element id of the list's pane, which takes focus when no row is left. */
  paneId: string;
  /** The ids in list order. Memoize it, because a new array counts as a list change. */
  ids: string[];
  /** Identifies the list, search, and filters in view. A row that leaves because this changed does not move focus. */
  viewKey: string;
  virtualizer: ListVirtualizer;
  focusedId: string | null;
  setFocusedId: (id: string | null) => void;
  /** Opens the item. The list calls it with `'key'` for Enter. */
  open: (id: string, input: OpenInput) => void;
  selection: ReadonlySet<string>;
  setSelection: (selection: Set<string>) => void;
};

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

/** Keyboard movement, focus after a row leaves, opening, and selection for a list of rows that carry `data-item-key`. */
export function useListNavigation({ paneId, ids, viewKey, virtualizer, focusedId, setFocusedId, open, selection, setSelection }: ListNavigationOptions) {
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

  const previousList = useRef({ ids, viewKey });
  useLayoutEffect(() => {
    const previous = previousList.current;
    previousList.current = { ids, viewKey };
    if (previous.viewKey === viewKey) {
      moveFocusOffRemovedRow(previous.ids);
    }
    // Runs only when the list changes, not when focus moves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids, viewKey]);

  // When the focused row leaves the list, focus goes to the row after it, or before it when it was last.
  function moveFocusOffRemovedRow(previousIds: string[]) {
    const position = focusedId === null ? -1 : previousIds.indexOf(focusedId);
    if (position === -1 || focusedIndex >= 0) {
      return;
    }
    const remaining = new Set(ids);
    const isRemaining = (id: string) => remaining.has(id);
    const target = previousIds.slice(position + 1).find(isRemaining) ?? previousIds.slice(0, position).reverse().find(isRemaining) ?? null;
    setFocusedId(target);
    const focusLost = document.activeElement === null || document.activeElement === document.body;
    if (!focusLost) {
      return;
    }
    if (target === null) {
      focusAfterLastInput(document.getElementById(paneId));
    } else {
      focusAfterRender.current = 'lastInput';
    }
  }

  const registerRow = useCallback((id: string, element: HTMLElement | null) => {
    if (element) {
      rowElements.current.set(id, element);
    } else {
      rowElements.current.delete(id);
    }
  }, []);

  /** Focuses the row that takes the tab stop, or the list's pane when no row is rendered. */
  function focusList() {
    focusWithRing((tabbableId === null ? undefined : rowElements.current.get(tabbableId)) ?? document.getElementById(paneId));
  }

  // Items hidden by a filter or search stay selected but are not counted.
  const countInView = useCallback((set: ReadonlySet<string>) => ids.filter((id) => set.has(id)).length, [ids]);

  const commitSelection = useCallback(
    (next: Set<string>) => {
      selectionRef.current = next;
      setSelection(next);
      announce(selectionMessage(countInView(next)));
    },
    [countInView, setSelection]
  );

  const handleToggleSelect = useCallback(
    (id: string, range: boolean) => {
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
    },
    [ids, commitSelection]
  );

  // The row handlers change only with the list, so a memoized row renders again only when its own props change.
  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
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
      // On a control, Space does what the control does.
      if (event.key === ' ' && target === row) {
        // Space would scroll the list.
        event.preventDefault();
        handleToggleSelect(id, event.shiftKey);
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
    },
    [ids, open, setFocusedId, virtualizer, handleToggleSelect]
  );

  /** Records that a row took DOM focus. */
  const handleFocusRow = useCallback(
    (id: string) => {
      if (focusedIdRef.current !== id) {
        focusedIdRef.current = id;
        setFocusedId(id);
      }
    },
    [setFocusedId]
  );

  function handleToggleAll() {
    commitSelection(allSelected ? new Set() : new Set(ids));
  }

  return { handleKeyDown, handleFocusRow, handleToggleSelect, handleToggleAll, allSelected, countInView, registerRow, tabbableId, focusList };
}
