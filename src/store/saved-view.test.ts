import { beforeEach, describe, expect, it } from 'vitest';
import { makeThread } from '../components/conversation/conversation-fixtures';
import type { NewsPost } from '../ipc/bindings/NewsPost';
import { installTauriMocks } from '../test/tauri-mocks';
import { useInboxStore } from './inbox-store';
import { useNewsStore } from './news-store';
import { useRestoreStore } from './restore-store';
import { restoreView, saveView } from './saved-view';
import { NO_FILTERS, useViewStore } from './view-store';
import { useWhatsNewStore } from './whats-new-store';

function post(guid: string): NewsPost {
  return { guid, source: 'changelog', title: guid, url: `https://github.blog/changelog/${guid}`, publishedAt: '2026-01-01T00:00:00Z', kind: null, labels: [], read: true, bookmarked: false, done: false };
}

/** Stands for a scroll area of the page. jsdom does no layout, so the offset is set as a plain property. */
function scroller(attribute: string, offset: number) {
  const element = document.body.appendChild(document.createElement('div'));
  element.setAttribute(attribute, '');
  Object.defineProperty(element, 'scrollTop', { value: offset });
}

function reset() {
  useViewStore.setState(useViewStore.getInitialState(), true);
  useInboxStore.setState(useInboxStore.getInitialState(), true);
  useNewsStore.setState(useNewsStore.getInitialState(), true);
  useRestoreStore.setState(useRestoreStore.getInitialState(), true);
  useWhatsNewStore.setState(useWhatsNewStore.getInitialState(), true);
}

describe('saved view', () => {
  beforeEach(() => {
    reset();
    document.body.replaceChildren();
  });

  it('should give back every part of the view, with both scroll positions', () => {
    const view = {
      screen: 'status' as const,
      statusReturnScreen: 'news' as const,
      nav: { kind: 'repo' as const, repo: 'acme/frontend' },
      filters: { ...NO_FILTERS, readStates: ['unread' as const] },
      query: 'flaky',
      scope: 'all' as const,
      selection: new Set(['a', 'b']),
      focusedId: 'b',
      openId: 'a',
      dividerSince: { rowKey: 'a', since: null },
      markedRead: { key: 'a', wholeThread: true },
      expandedRuns: { itemKey: 'a', ids: ['c15'] },
      news: { scope: 'bookmarked' as const, query: 'copilot', filters: { sources: ['blog' as const], readStates: [], labels: [] }, selection: new Set(['p1']), focusedId: 'p1', openId: 'p2' },
    };
    const openedThread = makeThread({ id: 'a', rowKey: 'a', isDone: true });
    useViewStore.setState(view);
    useInboxStore.setState({ openedThread });
    const announcement = { version: '9.9.0', skipLine: 'Or skip it.' };
    useWhatsNewStore.setState({ announcement });
    scroller('data-list-scroller', 320);
    scroller('data-pane-body', 540);
    const text = saveView();
    reset();

    restoreView(text);

    expect(useViewStore.getState()).toMatchObject(view);
    expect(useInboxStore.getState().openedThread).toEqual(openedThread);
    expect(useWhatsNewStore.getState().announcement).toEqual(announcement);
    expect(useRestoreStore.getState()).toMatchObject({ list: 320, content: 540 });
  });

  it('should drop the selected, focused, and open entries that are gone once their data is read', async () => {
    useViewStore.setState({ selection: new Set(['a', 'gone']), focusedId: 'gone', openId: 'gone' });
    useViewStore.getState().setNewsSelection(new Set(['p1', 'old']));
    useViewStore.getState().setNewsFocusedId('old');
    useViewStore.getState().setNewsOpenId('old');
    const text = saveView();
    reset();

    restoreView(text);
    expect(useViewStore.getState().openId).toBe('gone');
    useInboxStore.setState({ threads: [makeThread({ id: 'a', rowKey: 'a' })], snapshot: 'shown' });
    useNewsStore.setState({ posts: [post('p1')], loaded: true });
    await new Promise((resolve) => setTimeout(resolve));

    const view = useViewStore.getState();
    expect(view).toMatchObject({ selection: new Set(['a']), focusedId: null, openId: null });
    expect(view.news).toMatchObject({ selection: new Set(['p1']), focusedId: null, openId: null });
    expect(useRestoreStore.getState()).toMatchObject({ loading: false, content: null });
  });

  it('should finish when the list changes before the Done rows arrive', async () => {
    installTauriMocks({ list_done_threads: () => new Promise(() => undefined) });
    useViewStore.setState({ nav: { kind: 'done' } });
    const text = saveView();
    reset();

    restoreView(text);
    useViewStore.getState().setNav({ kind: 'inbox' });
    useInboxStore.setState({ snapshot: 'shown' });
    useNewsStore.setState({ loaded: true });
    await new Promise((resolve) => setTimeout(resolve));

    expect(useRestoreStore.getState().loading).toBe(false);
  });
});
