import { afterEach, describe, expect, it, vi } from 'vitest';

const KEY = 'gitthreads:sidebar-expansion';

async function loadModule() {
  vi.resetModules();
  return import('./sidebar-expansion-store');
}

describe('useSidebarExpansionStore', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('should reopen the sidebar with the rows the user expanded and collapsed', async () => {
    const first = await loadModule();
    first.useSidebarExpansionStore.getState().setNavParentExpanded('owner:acme', true);
    first.useSidebarExpansionStore.getState().setNavParentExpanded('attention', true);
    first.useSidebarExpansionStore.getState().setNavParentExpanded('attention', false);

    const second = await loadModule();
    const { expansion } = second.useSidebarExpansionStore.getState();

    expect(second.isNavParentExpanded(expansion, 'owner:acme')).toBe(true);
    expect(second.isNavParentExpanded(expansion, 'attention')).toBe(false);
  });

  it('should start sections expanded and owners collapsed, and remember a collapsed section', async () => {
    const first = await loadModule();
    expect(first.isNavParentExpanded({}, 'section:people')).toBe(true);
    expect(first.isNavParentExpanded({}, 'owner:acme')).toBe(false);

    first.useSidebarExpansionStore.getState().setNavParentExpanded('section:people', false);

    const second = await loadModule();
    expect(second.isNavParentExpanded(second.useSidebarExpansionStore.getState().expansion, 'section:people')).toBe(false);
  });

  it.each(['{not json', '[true]', 'null', JSON.stringify({ 'owner:acme': 'yes' })])('should start from the defaults for stored %s', async (stored) => {
    localStorage.setItem(KEY, stored);
    const { useSidebarExpansionStore, isNavParentExpanded } = await loadModule();

    expect(isNavParentExpanded(useSidebarExpansionStore.getState().expansion, 'owner:acme')).toBe(false);
  });

  it('should keep working for this session when localStorage throws', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const { useSidebarExpansionStore, isNavParentExpanded } = await loadModule();

    useSidebarExpansionStore.getState().setNavParentExpanded('owner:acme', true);

    expect(isNavParentExpanded(useSidebarExpansionStore.getState().expansion, 'owner:acme')).toBe(true);
  });
});
