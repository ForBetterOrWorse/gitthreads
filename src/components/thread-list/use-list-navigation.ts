import { useCallback, useEffect, useRef, type KeyboardEvent } from 'react';
import { focusWithRing } from '../../hooks/focus-pane';
import { announce } from '../live-region/announce';

type ListVirtualizer = { scrollToIndex: (index: number, options?: { align: 'auto' }) => void };

type ListNavigationOptions = {
  /** The ids in list order. */
  ids: string[];
  virtualizer: ListVirtualizer;
  focusedId: string | null;
  setFocusedId: (id: string | null) => void;
  setOpenId: (id: string) => void;
  selection: ReadonlySet<string>;
  setSelection: (selection: Set<string>) => void;
};

/** Keyboard movement, opening, and selection for a list of rows that carry `data-item-key`. */
export function useListNavigation({ ids, virtualizer, focusedId, setFocusedId, setOpenId, selection, setSelection }: ListNavigationOptions) {
  const rowElements = useRef(new Map<string, HTMLElement>());
  const focusAfterRender = useRef(false);
  const anchorId = useRef<string | null>(null);
  // The latest selection, so a toggle right after another one builds on it.
  const selectionRef = useRef(selection);
  selectionRef.current = selection;

  const focusedIndex = focusedId === null ? -1 : ids.indexOf(focusedId);
  const tabbableId = focusedIndex >= 0 ? focusedId : (ids[0] ?? null);
  const allSelected = ids.length > 0 && ids.every((id) => selection.has(id));

  useEffect(() => {
    if (focusAfterRender.current && focusedId !== null) {
      focusAfterRender.current = false;
      focusWithRing(rowElements.current.get(focusedId), { preventScroll: true });
    }
  }, [focusedId]);

  const registerRow = useCallback((id: string, element: HTMLElement | null) => {
    if (element) {
      rowElements.current.set(id, element);
    } else {
      rowElements.current.delete(id);
    }
  }, []);

  /** Focuses the focused row once the render that moved focus has run. */
  function focusRowAfterRender() {
    focusAfterRender.current = true;
  }

  /** The row that takes the tab stop, if it is rendered. */
  function tabbableRow(): HTMLElement | undefined {
    return tabbableId === null ? undefined : rowElements.current.get(tabbableId);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement;
    const id = target.dataset.itemKey;
    if (id === undefined || event.altKey || event.ctrlKey || event.metaKey) {
      return;
    }
    const current = ids.indexOf(id);
    if (event.key === 'Enter') {
      event.preventDefault();
      setOpenId(id);
      return;
    }
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step === 0) {
      return;
    }
    event.preventDefault();
    const next = Math.min(Math.max(current + step, 0), ids.length - 1);
    focusAfterRender.current = true;
    setFocusedId(ids[next]);
    virtualizer.scrollToIndex(next, { align: 'auto' });
    if (ids[next] === id) {
      focusAfterRender.current = false;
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
    announce(count === 0 ? 'Selection cleared' : `${count} selected`);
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

  return { handleKeyDown, handleToggleSelect, handleToggleAll, allSelected, countInView, registerRow, tabbableId, tabbableRow, focusRowAfterRender };
}
