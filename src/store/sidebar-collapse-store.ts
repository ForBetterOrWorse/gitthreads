import type { PanelImperativeHandle } from 'react-resizable-panels';
import { create } from 'zustand';

const OPEN_WIDTH_KEY = 'gitthreads:sidebar-open-width';

/** Matches the open width's floor in `app-shell.module.css`. */
export const SIDEBAR_MIN_SIZE = '13.5rem';

/** The open width in pixels, so the sidebar expands to the same width in a window of another size. */
function readOpenWidth(): number | null {
  try {
    const width = Number(localStorage.getItem(OPEN_WIDTH_KEY));
    return Number.isFinite(width) && width > 0 ? width : null;
  } catch {
    return null;
  }
}

/** Takes pixels. Kept because the panel library forgets the width of a collapsed panel across a restart. */
export function rememberSidebarWidth(width: number): void {
  try {
    localStorage.setItem(OPEN_WIDTH_KEY, String(width));
  } catch {
    // Storage is unavailable, so the sidebar expands to its minimum width after a restart.
  }
}

/** `snap` animates the width between collapsed and open. `settle` follows it, so a sidebar still being dragged catches up with the pointer instead of jumping to it. */
type SnapPhase = 'snap' | 'settle';

type SidebarCollapseState = {
  collapsed: boolean;
  snapPhase: SnapPhase | null;
  panel: PanelImperativeHandle | null;
  /** Copies the panel's state here. The app shell calls it on every layout change. */
  mirror: (panel: PanelImperativeHandle) => void;
  /** Moves from `snap` to `settle`, and from `settle` to none. */
  advanceSnap: () => void;
  toggle: () => void;
};

/**
 * A mirror of the sidebar panel. Whether it is collapsed lives inside `react-resizable-panels`, which restores it from the saved layout and offers only an imperative handle,
 * so the shortcut, Settings, and the sidebar's content could not otherwise read it or re-render when a drag changes it.
 */
export const useSidebarCollapseStore = create<SidebarCollapseState>()((set, get) => ({
  collapsed: false,
  snapPhase: null,
  panel: null,
  mirror: (panel) =>
    set((state) => {
      const collapsed = panel.isCollapsed();
      // A panel's first report restores the saved layout, which is not a snap.
      return { panel, collapsed, snapPhase: state.panel === panel && state.collapsed !== collapsed ? 'snap' : state.snapPhase };
    }),
  advanceSnap: () => set((state) => ({ snapPhase: state.snapPhase === 'snap' ? 'settle' : null })),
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
    panel.resize(width ?? SIDEBAR_MIN_SIZE);
  },
}));
