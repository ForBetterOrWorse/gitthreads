import { VisuallyHidden } from '@primer/react';
import type { ReactNode } from 'react';
import styles from './hidden-heading.module.css';

type HiddenHeadingProps = { level: 'h1' | 'h2'; children: ReactNode };

/** A heading that screen reader users can jump to and that takes no space on screen. */
export function HiddenHeading({ level: Level, children }: HiddenHeadingProps) {
  return (
    <Level className={styles.heading}>
      <VisuallyHidden>{children}</VisuallyHidden>
    </Level>
  );
}
