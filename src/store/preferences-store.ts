import { create } from 'zustand';

const SINGLE_KEY_SHORTCUTS_KEY = 'gitthreads:single-key-shortcuts';
const COLOR_MODE_KEY = 'gitthreads:color-mode';

export type ColorModePreference = 'auto' | 'light' | 'dark' | 'dark_dimmed';

const COLOR_MODES: readonly ColorModePreference[] = ['light', 'dark', 'dark_dimmed'];

type PreferencesState = {
  singleKeyShortcuts: boolean;
  /** Persists to `localStorage`. An unavailable storage keeps the choice for this session only. */
  setSingleKeyShortcuts: (singleKeyShortcuts: boolean) => void;
  /** `auto` follows the operating system appearance. */
  colorMode: ColorModePreference;
  /** Persists to `localStorage`. An unavailable storage keeps the choice for this session only. */
  setColorMode: (colorMode: ColorModePreference) => void;
};

function readSingleKeyShortcuts(): boolean {
  try {
    return localStorage.getItem(SINGLE_KEY_SHORTCUTS_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeSingleKeyShortcuts(singleKeyShortcuts: boolean): void {
  try {
    if (singleKeyShortcuts) {
      localStorage.setItem(SINGLE_KEY_SHORTCUTS_KEY, 'true');
    } else {
      localStorage.removeItem(SINGLE_KEY_SHORTCUTS_KEY);
    }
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

export const usePreferencesStore = create<PreferencesState>()((set) => ({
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
}));
