import { useId, type ReactNode } from 'react';
import styles from './sidebar-group.module.css';

/**
 * A named set of top-level rows. The name is not a row, so it can't be focused or folded, and the rows stay at the tree's first level.
 * A tree may hold only rows and groups of rows, so the text itself is hidden from assistive technology and names the group instead.
 * WebKit accepts only the roles `group` and `presentation` between a tree and its rows. Any other element, even one with the equivalent `none`,
 * makes it drop the tree, and VoiceOver then reads every row as a group.
 */
export function SidebarGroup({ title, children }: { title: string; children: ReactNode }) {
  const titleId = useId();
  return (
    <li role="presentation">
      <span id={titleId} role="presentation" aria-hidden="true" className={styles.title}>
        {title}
      </span>
      <ul role="group" aria-labelledby={titleId} className={styles.rows}>
        {children}
      </ul>
    </li>
  );
}
