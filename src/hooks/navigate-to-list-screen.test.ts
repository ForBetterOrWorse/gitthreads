import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installTauriMocks } from '../test/tauri-mocks';
import { useNewsStore } from '../store/news-store';
import { useViewStore } from '../store/view-store';
import { navigateToListScreen } from './navigate-to-list-screen';

describe('navigateToListScreen', () => {
  beforeEach(() => {
    useViewStore.setState(useViewStore.getInitialState(), true);
    useNewsStore.setState(useNewsStore.getInitialState(), true);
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

  it('should open the news, mark it seen, and focus navigation', () => {
    const markSeen = vi.fn();
    installTauriMocks({ mark_news_seen: markSeen });
    useNewsStore.setState({ hasUnseen: true });
    addNavigationPane();

    navigateToListScreen('news');

    expect(useViewStore.getState().screen).toBe('news');
    expect(useNewsStore.getState().hasUnseen).toBe(false);
    expect(markSeen).toHaveBeenCalledOnce();
    expect(document.body.querySelector('[role="treeitem"]')).toHaveFocus();
  });

  it('should close the news and focus navigation for the inbox', () => {
    useViewStore.setState({ screen: 'news' });
    addNavigationPane();

    navigateToListScreen('inbox');

    expect(useViewStore.getState().screen).toBe('inbox');
    expect(document.body.querySelector('[role="treeitem"]')).toHaveFocus();
  });

  it.each(['inbox', 'news'] as const)('should do nothing when already on %s', (screen) => {
    const markSeen = vi.fn();
    installTauriMocks({ mark_news_seen: markSeen });
    useViewStore.setState({ screen });
    useNewsStore.setState({ hasUnseen: true });
    addNavigationPane();
    const raf = vi.fn();
    vi.stubGlobal('requestAnimationFrame', raf);

    navigateToListScreen(screen);

    expect(markSeen).not.toHaveBeenCalled();
    expect(raf).not.toHaveBeenCalled();
  });
});
