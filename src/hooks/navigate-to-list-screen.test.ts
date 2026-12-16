import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installTauriMocks } from '../test/tauri-mocks';
import { useChangelogStore } from '../store/changelog-store';
import { useViewStore } from '../store/view-store';
import { navigateToListScreen } from './navigate-to-list-screen';

describe('navigateToListScreen', () => {
  beforeEach(() => {
    useViewStore.setState(useViewStore.getInitialState(), true);
    useChangelogStore.setState(useChangelogStore.getInitialState(), true);
    document.body.replaceChildren();
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  function addNavigationPane() {
    const pane = document.createElement('nav');
    pane.dataset.pane = 'navigation';
    const entry = document.createElement('div');
    entry.setAttribute('role', 'treeitem');
    entry.setAttribute('aria-current', 'true');
    entry.tabIndex = 0;
    pane.append(entry);
    document.body.append(pane);
  }

  it('should open the changelog, mark it seen, and focus navigation', () => {
    const markSeen = vi.fn();
    installTauriMocks({ mark_changelog_seen: markSeen });
    useChangelogStore.setState({ hasUnseen: true });
    addNavigationPane();

    navigateToListScreen('changelog');

    expect(useViewStore.getState().screen).toBe('changelog');
    expect(useChangelogStore.getState().hasUnseen).toBe(false);
    expect(markSeen).toHaveBeenCalledOnce();
    expect(document.body.querySelector('[role="treeitem"]')).toHaveFocus();
  });

  it('should close the changelog and focus navigation for the inbox', () => {
    useViewStore.setState({ screen: 'changelog' });
    addNavigationPane();

    navigateToListScreen('inbox');

    expect(useViewStore.getState().screen).toBe('inbox');
    expect(document.body.querySelector('[role="treeitem"]')).toHaveFocus();
  });

  it.each(['inbox', 'changelog'] as const)('should do nothing when already on %s', (screen) => {
    const markSeen = vi.fn();
    installTauriMocks({ mark_changelog_seen: markSeen });
    useViewStore.setState({ screen });
    useChangelogStore.setState({ hasUnseen: true });
    addNavigationPane();
    const raf = vi.fn();
    vi.stubGlobal('requestAnimationFrame', raf);

    navigateToListScreen(screen);

    expect(markSeen).not.toHaveBeenCalled();
    expect(raf).not.toHaveBeenCalled();
  });
});
