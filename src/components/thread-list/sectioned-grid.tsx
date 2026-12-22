import type { Virtualizer } from '@tanstack/react-virtual';
import { Fragment, type CSSProperties, type ReactNode } from 'react';
import type { DateSection } from '../../inbox/date-sections';
import styles from './sectioned-grid.module.css';
import { TALL_ROW_HEIGHT } from './list-metrics';
import { HEADER_HEIGHT, SectionHeader } from './section-header';
import type { ExitingRow } from './use-row-motion';

type SectionedGridProps<Item> = {
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  headers: readonly (DateSection | null)[];
  /** The grid's accessible name: "Threads", "Items", or "Posts". */
  label: string;
  /** Slides the rows and headers while the list changes. */
  sliding: boolean;
  renderRow: (index: number, offset: number) => ReactNode;
  /** Rows that just left the list. */
  exiting: readonly ExitingRow<Item>[];
  /** Renders the decorative copy of a row that just left, so it can fade out. */
  renderExitingRow: (item: Item, offset: number) => ReactNode;
};

/** The visible rows of a virtualized list, each under its date header when it opens a section. */
export function SectionedGrid<Item>({ virtualizer, headers, label, sliding, renderRow, exiting, renderExitingRow }: SectionedGridProps<Item>) {
  const windowStart = virtualizer.scrollOffset ?? 0;
  const windowEnd = windowStart + (virtualizer.scrollRect?.height ?? 0);
  const listSize = { '--list-size': `${virtualizer.getTotalSize()}px` } as CSSProperties;
  return (
    <div className={styles.grid} role="grid" aria-label={label} aria-multiselectable="true" aria-rowcount={headers.length} style={listSize}>
      {virtualizer.getVirtualItems().map((virtualItem) => {
        const section = headers[virtualItem.index];
        return (
          <Fragment key={virtualItem.key}>
            {section === null ? null : <SectionHeader section={section} offset={virtualItem.start} sliding={sliding} />}
            {renderRow(virtualItem.index, virtualItem.start + (section === null ? 0 : HEADER_HEIGHT))}
          </Fragment>
        );
      })}
      {exiting
        // The tallest row's height keeps every row in view. A copy just above the window does no harm.
        .filter((row) => row.offset + TALL_ROW_HEIGHT > windowStart && row.offset < windowEnd)
        .map((row) => (
          <Fragment key={`exiting-${row.key}`}>{renderExitingRow(row.item, row.offset)}</Fragment>
        ))}
    </div>
  );
}
