import { afterEach, describe, expect, it, vi } from 'vitest';

async function loadStore() {
  vi.resetModules();
  return (await import('./preferences-store')).usePreferencesStore;
}

describe('usePreferencesStore', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('should turn keyboard shortcuts on until the user turns them off, and keep that choice across a reload', async () => {
    const first = await loadStore();
    expect(first.getState().singleKeyShortcuts).toBe(true);
    first.getState().setSingleKeyShortcuts(false);

    const second = await loadStore();
    expect(second.getState().singleKeyShortcuts).toBe(false);
    second.getState().setSingleKeyShortcuts(true);

    const third = await loadStore();
    expect(third.getState().singleKeyShortcuts).toBe(true);
  });

  it('should fall back to on and keep working when localStorage throws', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const store = await loadStore();
    expect(store.getState().singleKeyShortcuts).toBe(true);

    store.getState().setSingleKeyShortcuts(false);

    expect(store.getState().singleKeyShortcuts).toBe(false);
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

  describe('sidebarRows', () => {
    const ROWS_KEY = 'gitthreads:sidebar-rows';

    it('should leave a row without a default of Off on when nothing is stored', async () => {
      const store = await loadStore();
      const { isSidebarRowOn } = await import('./preferences-store');

      expect(isSidebarRowOn(store.getState().sidebarRows, 'category:team-review-requested')).toBe(false);
      expect(isSidebarRowOn(store.getState().sidebarRows, 'group:your-prs')).toBe(true);
    });

    it('should keep the Done row off until the user turns it on, and read that choice back', async () => {
      const first = await loadStore();
      const { isSidebarRowOn } = await import('./preferences-store');
      expect(isSidebarRowOn(first.getState().sidebarRows, 'group:done')).toBe(false);

      first.getState().setSidebarRows([{ id: 'group:done', on: true }]);
      const second = await loadStore();

      expect(isSidebarRowOn(second.getState().sidebarRows, 'group:done')).toBe(true);
    });

    it('should read a batch back after a reload and drop a row written back to its default', async () => {
      const first = await loadStore();
      first.getState().setSidebarRows([
        { id: 'repo:mock-org/frontend', on: false },
        { id: 'category:team-review-requested', on: true },
      ]);

      const second = await loadStore();
      expect(second.getState().sidebarRows).toEqual({ 'repo:mock-org/frontend': false, 'category:team-review-requested': true });

      second.getState().setSidebarRows([{ id: 'repo:mock-org/frontend', on: true }]);
      expect(JSON.parse(localStorage.getItem(ROWS_KEY) ?? '{}')).toEqual({ 'category:team-review-requested': true });
    });

    it('should normalize imported rows by dropping entries equal to the default', async () => {
      const store = await loadStore();

      store.getState().replaceSidebarRows({ 'group:your-prs': true, 'owner:mock-org': false });

      expect(store.getState().sidebarRows).toEqual({ 'owner:mock-org': false });
    });

    it.each<{ saved: Record<string, boolean>; rows: Record<string, boolean> }>([
      { saved: { 'group:viewer': false, 'group:organizations': false, 'group:people': false }, rows: { 'group:repositories': false } },
      { saved: { 'group:organizations': false, 'owner:mock-org': false }, rows: { 'owner:mock-org': false } },
      { saved: { 'group:viewer': false, 'group:people': false }, rows: {} },
    ])('should turn the saved switches $saved of the three old owner groups into $rows, from storage and from a backup', async ({ saved, rows }) => {
      localStorage.setItem(ROWS_KEY, JSON.stringify(saved));
      const stored = await loadStore();
      expect(stored.getState().sidebarRows).toEqual(rows);

      stored.getState().replaceSidebarRows(saved);
      expect(stored.getState().sidebarRows).toEqual(rows);
    });

    it.each(['{not json', '[true]', '"text"', 'null'])('should use defaults for stored %s', async (stored) => {
      localStorage.setItem(ROWS_KEY, stored);
      const store = await loadStore();

      expect(store.getState().sidebarRows).toEqual({});
    });

    it('should keep the valid entries when some stored entries are not booleans', async () => {
      localStorage.setItem(ROWS_KEY, JSON.stringify({ 'owner:mock-org': false, 'repo:a/b': 'no' }));
      const store = await loadStore();

      expect(store.getState().sidebarRows).toEqual({ 'owner:mock-org': false });
    });
  });

  describe('shortcutKeys', () => {
    const KEYS_KEY = 'gitthreads:shortcut-keys';

    it('should keep a batch of keys across a reload, drop one written back to its default, and reset them all', async () => {
      const first = await loadStore();
      first.getState().setShortcutKeys([
        { action: 'done', key: 'r' },
        { action: 'read', key: 'e' },
        { action: 'search', key: null },
      ]);

      const second = await loadStore();
      expect(second.getState().shortcutKeys).toEqual({ done: 'r', read: 'e', search: null });

      second.getState().setShortcutKeys([
        { action: 'done', key: 'e' },
        { action: 'read', key: 'r' },
      ]);
      expect((await loadStore()).getState().shortcutKeys).toEqual({ search: null });

      second.getState().resetShortcutKeys();
      expect((await loadStore()).getState().shortcutKeys).toEqual({});
    });

    it('should drop what it cannot use from imported keys and keep the rest across a reload', async () => {
      const store = await loadStore();

      store.getState().replaceShortcutKeys({ done: 'g e', read: 'g' });

      expect((await loadStore()).getState().shortcutKeys).toEqual({ done: 'g e' });
    });

    it.each(['{not json', '{"done":"g"}'])('should use the default keys for stored %s', async (stored) => {
      localStorage.setItem(KEYS_KEY, stored);

      expect((await loadStore()).getState().shortcutKeys).toEqual({});
    });
  });

  describe('zoom', () => {
    it('should keep the level across a reload', async () => {
      (await loadStore()).getState().setZoom(125);

      const second = await loadStore();
      expect(second.getState().zoom).toBe(125);
      second.getState().setZoom(100);

      expect((await loadStore()).getState().zoom).toBe(100);
    });

    it.each(['300', 'large'])('should use 100% for a stored %s', async (stored) => {
      localStorage.setItem('gitthreads:zoom', stored);

      expect((await loadStore()).getState().zoom).toBe(100);
    });
  });
});
