import { defaultRangeExtractor, useVirtualizer, type Range, type Virtualizer } from '@tanstack/react-virtual';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { DateSection } from '../../inbox/date-sections';
import { useRestoreStore } from '../../store/restore-store';
import { ROW_HEIGHT } from './list-metrics';
import { HEADER_HEIGHT } from './section-header';

const OVERSCAN = 8;

type SectionedVirtualizerOptions = {
  /** Item keys in list order. */
  ids: string[];
  focusedId: string | null;
  /** One entry per item: the date section the item opens, or null. */
  headers: readonly (DateSection | null)[];
  /** One row height per item, for a list whose rows differ. Without it every row is `ROW_HEIGHT`. */
  heights?: readonly number[];
  /** Changes with the view, filters, or search. Each change scrolls to the top. */
  resetKey: string;
};

/**
 * The virtualizer for a list of rows grouped under date headers, which keeps the user's place when rows above it change.
 * Attach `scrollerRef` to the scrolling element.
 */
export function useSectionedVirtualizer({ ids, focusedId, headers, heights, resetKey }: SectionedVirtualizerOptions): {
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  scrollerRef: RefObject<HTMLDivElement | null>;
  /** Each row's top in pixels, by key. A row that opens a section sits below its header. */
  rowOffsets: Map<string, number>;
} {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const focusedIndex = focusedId === null ? -1 : ids.indexOf(focusedId);

  // A focused row that scrolled out of the window stays mounted, so focus is not lost.
  const rangeExtractor = useCallback(
    (range: Range) => {
      const indexes = defaultRangeExtractor(range);
      if (focusedIndex >= 0 && !indexes.includes(focusedIndex)) {
        indexes.push(focusedIndex);
        indexes.sort((a, b) => a - b);
      }
      return indexes;
    },
    [focusedIndex]
  );

  // A restored list starts where it was. Its offset goes in only once the rows are read, because an empty list can't hold it.
  const restoring = useRestoreStore((state) => state.list !== null);
  const loading = useRestoreStore((state) => state.loading);
  const [mounted] = useState(() => ({ offset: useRestoreStore.getState().list ?? 0, resetKey }));

  const virtualizer = useVirtualizer({
    count: ids.length,
    // Off until the rows are read. When it turns on, it scrolls the element to the initial offset itself, without waiting for a
    // scroll event, which a page that isn't on screen may not get.
    enabled: !(restoring && loading),
    initialOffset: () => (resetKey === mounted.resetKey ? mounted.offset : 0),
    getScrollElement: () => scrollerRef.current,
    // A virtual item is a row plus the header above it, if any, so indexes stay item indexes.
    estimateSize: (index) => (heights?.[index] ?? ROW_HEIGHT) + (headers[index] === null ? 0 : HEADER_HEIGHT),
    getItemKey: (index) => ids[index],
    overscan: OVERSCAN,
    rangeExtractor,
  });

  // The virtualizer caches item sizes by count and key, so a header that appears or moves, or a row that changes
  // height, while both stay the same (a sync that changes the newest item, or midnight) needs a new measurement.
  useLayoutEffect(() => {
    virtualizer.measure();
  }, [virtualizer, headers, heights]);

  const rowOffsets = useMemo(() => {
    const offsets = new Map<string, number>();
    let top = 0;
    ids.forEach((id, index) => {
      top += headers[index] === null ? 0 : HEADER_HEIGHT;
      offsets.set(id, top);
      top += heights?.[index] ?? ROW_HEIGHT;
    });
    return offsets;
  }, [ids, headers, heights]);

  // Rows and headers above the viewport change the list's height. Shift the scroll offset by the same amount
  // so the focused row (or, without focus, the first visible row) stays where it was. At the top, new rows show.
  const previousLayout = useRef({ ids, rowOffsets, heights });
  useLayoutEffect(() => {
    const previous = previousLayout.current;
    previousLayout.current = { ids, rowOffsets, heights };
    const offset = virtualizer.scrollOffset ?? 0;
    if (offset <= 0) {
      return;
    }
    const anchor = focusedId !== null && previous.rowOffsets.has(focusedId) ? focusedId : previous.ids.find((id, index) => (previous.rowOffsets.get(id) ?? 0) + (previous.heights?.[index] ?? ROW_HEIGHT) > offset);
    const from = anchor === undefined ? undefined : previous.rowOffsets.get(anchor);
    const to = anchor === undefined ? undefined : rowOffsets.get(anchor);
    if (from !== undefined && to !== undefined && to !== from) {
      virtualizer.scrollToOffset(offset + to - from);
    }
    // Runs only when the layout changes, not when focus moves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowOffsets]);

  // Runs after the virtualizer's own effects, so the offset is in place.
  useLayoutEffect(() => {
    if (restoring && !loading) {
      useRestoreStore.setState({ list: null });
    }
  }, [restoring, loading]);

  // A change of view, filters, or search starts at the top. The virtualizer instance is stable across renders.
  const previousResetKey = useRef(resetKey);
  useEffect(() => {
    if (previousResetKey.current === resetKey) {
      return;
    }
    previousResetKey.current = resetKey;
    useRestoreStore.setState({ list: null });
    virtualizer.scrollToOffset(0);
  }, [virtualizer, resetKey]);

  return { virtualizer, scrollerRef, rowOffsets };
}
