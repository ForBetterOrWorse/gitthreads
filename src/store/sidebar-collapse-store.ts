import type { PanelImperativeHandle } from 'react-resizable-panels';
import { create } from 'zustand';

const OPEN_WIDTH_KEY = 'gitthreads:sidebar-width';

export const SIDEBAR_MIN_SIZE = '15rem';

/** The open width as a percentage of the window's panels, the unit the saved layout uses. */
function readOpenWidth(): number | null {
  try {
    const width = Number(localStorage.getItem(OPEN_WIDTH_KEY));
    return Number.isFinite(width) && width > 0 ? width : null;
  } catch {
    return null;
  }
}

/** Kept because the panel library forgets the width of a collapsed panel across a restart. */
export function rememberSidebarWidth(width: number): void {
  try {
    localStorage.setItem(OPEN_WIDTH_KEY, String(width));
  } catch {
    // Storage is unavailable, so the sidebar expands to its minimum width after a restart.
  }
}

type SidebarCollapseState = {
  collapsed: boolean;
  panel: PanelImperativeHandle | null;
  /** Copies the panel's state here. The app shell calls it on every layout change. */
  mirror: (panel: PanelImperativeHandle) => void;
  toggle: () => void;
};

/**
 * A mirror of the sidebar panel. Whether it is collapsed lives inside `react-resizable-panels`, which restores it from the saved layout and offers only an imperative handle,
 * so the shortcut, Settings, and the sidebar's content could not otherwise read it or re-render when a drag changes it.
 */
export const useSidebarCollapseStore = create<SidebarCollapseState>()((set, get) => ({
  collapsed: false,
  panel: null,
  mirror: (panel) => set({ panel, collapsed: panel.isCollapsed() }),
  toggle: () => {
    const { panel } = get();
    if (panel === null) {
      throw new Error('The sidebar panel is not mounted');
    }
    if (!panel.isCollapsed()) {
      panel.collapse();
      return;
    }
    const width = readOpenWidth();
    if (width !== null) {
      panel.resize(`${width}%`);
    }
    // With no saved width, or one from a much wider window that falls under the minimum here, the library leaves the panel collapsed.
    if (panel.isCollapsed()) {
      panel.resize(SIDEBAR_MIN_SIZE);
    }
  },
}));
