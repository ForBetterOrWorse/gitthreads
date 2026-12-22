import { defaultRangeExtractor, useVirtualizer, type Range, type Virtualizer } from '@tanstack/react-virtual';
import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import type { DateSection } from '../../inbox/date-sections';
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
  /** Changes when the user switches view or filters. Each change scrolls to the top. */
  resetKey: string;
};

/** The virtualizer for a list of rows grouped under date headers. Attach `scrollerRef` to the scrolling element. */
export function useSectionedVirtualizer({ ids, focusedId, headers, heights, resetKey }: SectionedVirtualizerOptions): {
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  scrollerRef: RefObject<HTMLDivElement | null>;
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

  const virtualizer = useVirtualizer({
    count: ids.length,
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

  // A different view starts at the top. The virtualizer instance is stable across renders.
  useEffect(() => {
    virtualizer.scrollToOffset(0);
  }, [virtualizer, resetKey]);

  return { virtualizer, scrollerRef };
}
