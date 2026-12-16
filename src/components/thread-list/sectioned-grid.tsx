import type { Virtualizer } from '@tanstack/react-virtual';
import { Fragment, type CSSProperties, type ReactNode } from 'react';
import type { DateSection } from '../../inbox/date-sections';
import styles from './sectioned-grid.module.css';
import { HEADER_HEIGHT, SectionHeader } from './section-header';

type SectionedGridProps = {
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  headers: readonly (DateSection | null)[];
  /** The grid's accessible name: "Threads", "Items", or "Posts". */
  label: string;
  /** Slides the rows and headers while the list changes. */
  sliding?: boolean;
  renderRow: (index: number, offset: number) => ReactNode;
  /** Rendered inside the grid after the rows. */
  children?: ReactNode;
};

/** The visible rows of a virtualized list, each under its date header when it opens a section. */
export function SectionedGrid({ virtualizer, headers, label, sliding = false, renderRow, children }: SectionedGridProps) {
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
      {children}
    </div>
  );
}
