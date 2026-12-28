import { TreeView } from '@primer/react';
import type { ReactNode } from 'react';
import styles from './sidebar-tree.module.css';

/** The tree every sidebar is built from, with an indent deep enough to show the hierarchy without dividers. */
export function SidebarTree({ label, children }: { label: string; children: ReactNode }) {
  return (
    <TreeView aria-label={label} className={styles.tree}>
      {children}
    </TreeView>
  );
}
