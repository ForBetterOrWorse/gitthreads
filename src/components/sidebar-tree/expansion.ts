import { useEffect } from 'react';
import { isNavParentExpanded, useSidebarExpansionStore, type SidebarExpansion } from '../../store/sidebar-expansion-store';

/** Controlled expansion for a parent row, saved across launches by the sidebar expansion store. */
export type Expansion = { expanded: boolean; onExpandedChange: (expanded: boolean) => void };

export function expansionOf(expansion: SidebarExpansion, id: string): Expansion {
  return { expanded: isNavParentExpanded(expansion, id), onExpandedChange: (expanded) => useSidebarExpansionStore.getState().setNavParentExpanded(id, expanded) };
}

/**
 * Expands the rows above the current one, outermost first, so it shows.
 * It runs when `selection` changes, so a manual collapse lasts until the next selection.
 * The ids are joined into one string so a rebuild that doesn't move the row doesn't run it again.
 */
export function useExpandAncestors(selection: unknown, ancestorIds: readonly string[]): void {
  const joined = ancestorIds.join(' ');
  useEffect(() => {
    for (const id of joined.split(' ').filter(Boolean)) {
      useSidebarExpansionStore.getState().setNavParentExpanded(id, true);
    }
  }, [selection, joined]);
}
