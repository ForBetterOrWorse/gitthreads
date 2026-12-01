import { afterEach, describe, expect, it, vi } from 'vitest';

const KEY = 'gitthreads:single-key-shortcuts';

async function loadStore() {
  vi.resetModules();
  return (await import('./preferences-store')).usePreferencesStore;
}

describe('usePreferencesStore', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('should persist the choice across a reload and remove the key when turned off', async () => {
    const first = await loadStore();
    first.getState().setSingleKeyShortcuts(true);
    expect(localStorage.getItem(KEY)).toBe('true');

    const second = await loadStore();
    expect(second.getState().singleKeyShortcuts).toBe(true);

    second.getState().setSingleKeyShortcuts(false);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('should fall back to off and keep working when localStorage throws', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const store = await loadStore();
    expect(store.getState().singleKeyShortcuts).toBe(false);

    store.getState().setSingleKeyShortcuts(true);

    expect(store.getState().singleKeyShortcuts).toBe(true);
  });

  describe('colorMode', () => {
    const COLOR_KEY = 'gitthreads:color-mode';

    it.each([
      { stored: 'dark', mode: 'dark' },
      { stored: 'dark_dimmed', mode: 'dark_dimmed' },
      { stored: 'sepia', mode: 'auto' },
    ])('should read the stored color mode $stored as $mode', async ({ stored, mode }) => {
      localStorage.setItem(COLOR_KEY, stored);
      const store = await loadStore();

      expect(store.getState().colorMode).toBe(mode);
    });

    it.each([
      { from: 'auto', mode: 'light', stored: 'light' },
      { from: 'auto', mode: 'dark_dimmed', stored: 'dark_dimmed' },
      { from: 'light', mode: 'auto', stored: null },
    ] as const)('should write the color mode $mode over $from as $stored', async ({ from, mode, stored }) => {
      const store = await loadStore();
      store.getState().setColorMode(from);

      store.getState().setColorMode(mode);

      expect(store.getState().colorMode).toBe(mode);
      expect(localStorage.getItem(COLOR_KEY)).toBe(stored);
    });

    it('should not throw when localStorage is unavailable', async () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('blocked');
      });
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('blocked');
      });
      vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
        throw new Error('blocked');
      });
      const store = await loadStore();
      expect(store.getState().colorMode).toBe('auto');

      store.getState().setColorMode('dark');
      expect(store.getState().colorMode).toBe('dark');
      store.getState().setColorMode('auto');

      expect(store.getState().colorMode).toBe('auto');
    });
  });
});
