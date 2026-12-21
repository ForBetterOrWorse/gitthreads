import type { Source } from '../ipc/bindings/Source';
import { create } from 'zustand';

const STORAGE_KEY = 'gitthreads:sidebar-expansion';

/** Sidebar parents whose expanded state differs from the default, keyed by tree item id. `true` is expanded. */
export type SidebarExpansion = Record<string, boolean>;

const SECTION_PREFIX = 'section:';

/** The tree item id of a top-level sidebar section: Priority or an owner group in the inbox, a source on the news screen. */
export function sectionId(key: 'priority' | 'viewer' | 'organizations' | 'people' | Source): string {
  return `${SECTION_PREFIX}${key}`;
}

export const PRIORITY_SECTION_ID = sectionId('priority');

/** Sections start expanded so a new user sees every list. Owners and Need attention start collapsed to keep a long sidebar short. */
function expandedByDefault(id: string): boolean {
  return id.startsWith(SECTION_PREFIX);
}

export function isNavParentExpanded(expansion: SidebarExpansion, id: string): boolean {
  return expansion[id] ?? expandedByDefault(id);
}

function read(): SidebarExpansion {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored === null) {
      return {};
    }
    const parsed: unknown = JSON.parse(stored);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean'));
  } catch {
    return {};
  }
}

function write(expansion: SidebarExpansion): void {
  try {
    if (Object.keys(expansion).length === 0) {
      localStorage.removeItem(STORAGE_KEY);
    } else {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(expansion));
    }
  } catch {
    // Storage is unavailable, so the sidebar opens with the default expansion on the next launch.
  }
}

type SidebarExpansionState = {
  expansion: SidebarExpansion;
  /** Persists to `localStorage`, so the sidebar reopens as the user left it. */
  setNavParentExpanded: (id: string, expanded: boolean) => void;
};

export const useSidebarExpansionStore = create<SidebarExpansionState>()((set, get) => ({
  expansion: read(),
  setNavParentExpanded: (id, expanded) => {
    if (isNavParentExpanded(get().expansion, id) === expanded) {
      return;
    }
    const { [id]: _previous, ...rest } = get().expansion;
    const next = expanded === expandedByDefault(id) ? rest : { ...rest, [id]: expanded };
    write(next);
    set({ expansion: next });
  },
}));
