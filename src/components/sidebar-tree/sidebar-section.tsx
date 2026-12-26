import { TreeView } from '@primer/react';
import type { ReactNode } from 'react';
import { isNavParentExpanded, useSidebarExpansionStore } from '../../store/sidebar-expansion-store';
import dividerStyles from './row-divider.module.css';
import styles from './sidebar-section.module.css';

/** A top-level row that names a part of the sidebar and folds it, like a section of a desktop app's sidebar. */
export function SidebarSection({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  const expanded = useSidebarExpansionStore((state) => isNavParentExpanded(state.expansion, id));
  return (
    <TreeView.Item id={id} className={dividerStyles.divided} expanded={expanded} onExpandedChange={(next) => useSidebarExpansionStore.getState().setNavParentExpanded(id, next)}>
      <span className={styles.title}>{title}</span>
      <TreeView.SubTree>{children}</TreeView.SubTree>
    </TreeView.Item>
  );
}
