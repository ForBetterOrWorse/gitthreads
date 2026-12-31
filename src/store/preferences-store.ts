import { create } from 'zustand';
import type { ShortcutAction } from '../keyboard/shortcut-actions';
import { cleanShortcutKeys, withoutDefaultKeys, type ShortcutKeys } from '../keyboard/shortcut-keys';

const SINGLE_KEY_SHORTCUTS_KEY = 'gitthreads:single-key-shortcuts';
const COLOR_MODE_KEY = 'gitthreads:color-mode';
const SIDEBAR_ROWS_KEY = 'gitthreads:sidebar-rows';
const SHORTCUT_KEYS_KEY = 'gitthreads:shortcut-keys';
const ZOOM_KEY = 'gitthreads:zoom';

/** Sidebar rows that are Off until the user turns them On. Every other row is On by default. */
export const SIDEBAR_ROWS_OFF_BY_DEFAULT: readonly string[] = ['category:team-review-requested', 'group:done'];

export type SidebarRows = Record<string, boolean>;

export type ColorModePreference = 'auto' | 'light' | 'dark' | 'dark_dimmed';

const COLOR_MODES: readonly ColorModePreference[] = ['light', 'dark', 'dark_dimmed'];

/** In percent. Rust accepts only this range (`ZOOM_PERCENT` in `src-tauri/src/window.rs`). */
export const ZOOM_LEVELS = [80, 90, 100, 110, 125, 150] as const;

export type ZoomLevel = (typeof ZOOM_LEVELS)[number];

export const DEFAULT_ZOOM: ZoomLevel = 100;

type PreferencesState = {
  /** On until the user turns it Off. */
  singleKeyShortcuts: boolean;
  /** Persists to `localStorage`. An unavailable storage keeps the choice for this session only. */
  setSingleKeyShortcuts: (singleKeyShortcuts: boolean) => void;
  /** `auto` follows the operating system appearance. */
  colorMode: ColorModePreference;
  /** Persists to `localStorage`. An unavailable storage keeps the choice for this session only. */
  setColorMode: (colorMode: ColorModePreference) => void;
  /** Rows whose On/Off state differs from the default, keyed by rule id (`scope:key`, lowercase). */
  sidebarRows: SidebarRows;
  /** Applies a batch of changes and persists once. A write equal to the default removes the entry. */
  setSidebarRows: (writes: { id: string; on: boolean }[]) => void;
  /** Replaces every choice, for an import. */
  replaceSidebarRows: (rows: SidebarRows) => void;
  /** The keys that differ from the defaults. */
  shortcutKeys: ShortcutKeys;
  /** Applies a batch of changes and persists once. A write equal to the default removes the entry. An unavailable storage keeps the keys for this session only. */
  setShortcutKeys: (writes: { action: ShortcutAction; key: string | null }[]) => void;
  resetShortcutKeys: () => void;
  /** Replaces every key, for an import. Drops what the app can't use. */
  replaceShortcutKeys: (keys: unknown) => void;
  zoom: ZoomLevel;
  /** Persists to `localStorage`. An unavailable storage keeps the choice for this session only. A level the app doesn't offer, as an edited backup may have, changes nothing. */
  setZoom: (percent: number) => void;
};

export function isSidebarRowOn(rows: SidebarRows, id: string): boolean {
  return rows[id] ?? !SIDEBAR_ROWS_OFF_BY_DEFAULT.includes(id);
}

function withoutDefaults(rows: SidebarRows): SidebarRows {
  return Object.fromEntries(Object.entries(rows).filter(([id, on]) => on !== isSidebarRowOn({}, id)));
}

/** Turns the three owner group switches of an older release's saved choices or backup into the Repositories switch, which is Off only when all three were. */
function withRepositoriesGroup({ 'group:viewer': viewer, 'group:organizations': organizations, 'group:people': people, ...rows }: SidebarRows): SidebarRows {
  return viewer === false && organizations === false && people === false ? { ...rows, 'group:repositories': false } : rows;
}

function readSidebarRows(): SidebarRows {
  try {
    const stored = localStorage.getItem(SIDEBAR_ROWS_KEY);
    if (stored === null) {
      return {};
    }
    const parsed: unknown = JSON.parse(stored);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    const valid = Object.entries(parsed).filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean');
    return withoutDefaults(withRepositoriesGroup(Object.fromEntries(valid)));
  } catch {
    return {};
  }
}

function writeSidebarRows(rows: SidebarRows): void {
  try {
    if (Object.keys(rows).length === 0) {
      localStorage.removeItem(SIDEBAR_ROWS_KEY);
    } else {
      localStorage.setItem(SIDEBAR_ROWS_KEY, JSON.stringify(rows));
    }
  } catch {
    // Storage is unavailable, so the choices reset on the next launch.
  }
}

function readShortcutKeys(): ShortcutKeys {
  try {
    const stored = localStorage.getItem(SHORTCUT_KEYS_KEY);
    return stored === null ? {} : cleanShortcutKeys(JSON.parse(stored));
  } catch {
    return {};
  }
}

function writeShortcutKeys(keys: ShortcutKeys): void {
  try {
    if (Object.keys(keys).length === 0) {
      localStorage.removeItem(SHORTCUT_KEYS_KEY);
    } else {
      localStorage.setItem(SHORTCUT_KEYS_KEY, JSON.stringify(keys));
    }
  } catch {
    // Storage is unavailable, so the keys reset on the next launch.
  }
}

function readSingleKeyShortcuts(): boolean {
  try {
    return localStorage.getItem(SINGLE_KEY_SHORTCUTS_KEY) !== 'false';
  } catch {
    return true;
  }
}

function writeSingleKeyShortcuts(singleKeyShortcuts: boolean): void {
  try {
    localStorage.setItem(SINGLE_KEY_SHORTCUTS_KEY, String(singleKeyShortcuts));
  } catch {
    // Storage is unavailable, so the preference resets on the next launch.
  }
}

function readColorMode(): ColorModePreference {
  try {
    const stored = localStorage.getItem(COLOR_MODE_KEY);
    return COLOR_MODES.find((mode) => mode === stored) ?? 'auto';
  } catch {
    return 'auto';
  }
}

function writeColorMode(colorMode: ColorModePreference): void {
  try {
    if (colorMode === 'auto') {
      localStorage.removeItem(COLOR_MODE_KEY);
    } else {
      localStorage.setItem(COLOR_MODE_KEY, colorMode);
    }
  } catch {
    // Storage is unavailable, so the preference resets on the next launch.
  }
}

function zoomLevel(percent: number): ZoomLevel | undefined {
  return ZOOM_LEVELS.find((level) => level === percent);
}

function readZoom(): ZoomLevel {
  try {
    return zoomLevel(Number(localStorage.getItem(ZOOM_KEY))) ?? DEFAULT_ZOOM;
  } catch {
    return DEFAULT_ZOOM;
  }
}

function writeZoom(zoom: ZoomLevel): void {
  try {
    if (zoom === DEFAULT_ZOOM) {
      localStorage.removeItem(ZOOM_KEY);
    } else {
      localStorage.setItem(ZOOM_KEY, String(zoom));
    }
  } catch {
    // Storage is unavailable, so the preference resets on the next launch.
  }
}

export const usePreferencesStore = create<PreferencesState>()((set, get) => ({
  singleKeyShortcuts: readSingleKeyShortcuts(),
  setSingleKeyShortcuts: (singleKeyShortcuts) => {
    writeSingleKeyShortcuts(singleKeyShortcuts);
    set({ singleKeyShortcuts });
  },
  colorMode: readColorMode(),
  setColorMode: (colorMode) => {
    writeColorMode(colorMode);
    set({ colorMode });
  },
  sidebarRows: readSidebarRows(),
  setSidebarRows: (writes) => {
    const rows = { ...get().sidebarRows };
    for (const { id, on } of writes) {
      rows[id] = on;
    }
    const next = withoutDefaults(rows);
    writeSidebarRows(next);
    set({ sidebarRows: next });
  },
  replaceSidebarRows: (rows) => {
    const next = withoutDefaults(withRepositoriesGroup(rows));
    writeSidebarRows(next);
    set({ sidebarRows: next });
  },
  shortcutKeys: readShortcutKeys(),
  setShortcutKeys: (writes) => {
    const keys = { ...get().shortcutKeys };
    for (const { action, key } of writes) {
      keys[action] = key;
    }
    const next = withoutDefaultKeys(keys);
    writeShortcutKeys(next);
    set({ shortcutKeys: next });
  },
  resetShortcutKeys: () => {
    writeShortcutKeys({});
    set({ shortcutKeys: {} });
  },
  replaceShortcutKeys: (keys) => {
    const next = cleanShortcutKeys(keys);
    writeShortcutKeys(next);
    set({ shortcutKeys: next });
  },
  zoom: readZoom(),
  setZoom: (percent) => {
    const zoom = zoomLevel(percent);
    if (zoom === undefined) {
      return;
    }
    writeZoom(zoom);
    set({ zoom });
  },
}));
