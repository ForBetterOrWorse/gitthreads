import type { CSSProperties } from 'react';
import { DATE_SECTION_LABELS, type DateSection } from '../../inbox/date-sections';
import styles from './section-header.module.css';

/** Pixel height of a section header. Matches the `block-size` in `section-header.module.css` (32px token). */
export const HEADER_HEIGHT = 32;

type SectionHeaderProps = {
  section: DateSection;
  /** Vertical position in pixels, applied through the `--row-offset` custom property. */
  offset: number;
  /** Slides with the rows while the list changes. */
  sliding: boolean;
};

/**
 * A date label above the first row of its span. Hidden from assistive technology: every row's accessible name
 * already ends with its time, and a row in a grid cannot hold a heading without breaking the grid's row count.
 */
export function SectionHeader({ section, offset, sliding }: SectionHeaderProps) {
  const position = { '--row-offset': `${offset}px` } as CSSProperties;
  return (
    <div aria-hidden="true" data-sliding={sliding} className={styles.header} style={position}>
      {DATE_SECTION_LABELS[section]}
    </div>
  );
}
