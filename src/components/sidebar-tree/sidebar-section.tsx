import { TreeView } from '@primer/react';
import type { ReactNode } from 'react';
import { useSidebarExpansionStore } from '../../store/sidebar-expansion-store';
import { expansionOf } from './expansion';
import { SidebarItem } from './sidebar-item';

/** A top-level row that only folds and unfolds the rows under it. */
export function SidebarSection({ id, title, icon, children }: { id: string; title: string; icon: ReactNode; children: ReactNode }) {
  const expansion = useSidebarExpansionStore((state) => state.expansion);
  return (
    <SidebarItem id={id} label={title} icon={icon} expansion={expansionOf(expansion, id)}>
      <TreeView.SubTree>{children}</TreeView.SubTree>
    </SidebarItem>
  );
}
