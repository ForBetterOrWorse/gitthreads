import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as announcer from '../components/live-region/announce';
import type { NewsChangeSource } from '../ipc/bindings/NewsChangeSource';
import type { NewsCheck } from '../ipc/bindings/NewsCheck';
import type { NewsPost } from '../ipc/bindings/NewsPost';
import { emitMockEvent, installTauriMocks } from '../test/tauri-mocks';
import { useNewsStore } from './news-store';
import { usePreferencesStore } from './preferences-store';
import { useViewStore } from './view-store';
import { useWindowFocusStore } from './window-focus-store';

function post(guid: string, read: boolean): NewsPost {
  return { guid, source: 'changelog', title: guid, url: `https://github.blog/changelog/${guid}`, publishedAt: '2026-01-01T00:00:00Z', kind: null, labels: [], read, bookmarked: false, done: false };
}

describe('news store', () => {
  beforeEach(() => {
    useViewStore.setState(useViewStore.getInitialState(), true);
    useNewsStore.setState({ ...useNewsStore.getInitialState(), posts: [post('a', false), post('b', true), post('c', false)] }, true);
  });

  it('should revert only the posts it changed and show the banner when saving fails', async () => {
    installTauriMocks({
      set_news_read: () => {
        throw new Error('disk full');
      },
    });

    await useNewsStore.getState().setRead(['a', 'b'], true);

    expect(useNewsStore.getState().posts.map((p) => p.read)).toEqual([false, true, false]);
    expect(useViewStore.getState().failure?.message).toMatch(/^Couldn't mark posts as read\./);
  });

  it('should close the open post and drop it from the selection when it is marked done', async () => {
    installTauriMocks({ mark_news_done: () => undefined });
    useViewStore.getState().setNewsOpenId('a');
    useViewStore.getState().setNewsSelection(new Set(['a', 'c']));

    await useNewsStore.getState().markDone(['a']);

    expect(useNewsStore.getState().posts.map((p) => p.guid)).toEqual(['b', 'c']);
    expect(useViewStore.getState().news.openId).toBeNull();
    expect(useViewStore.getState().news.selection).toEqual(new Set(['c']));
  });

  it('should put done posts back and show the banner when saving fails', async () => {
    installTauriMocks({
      mark_news_done: () => {
        throw new Error('disk full');
      },
    });

    await useNewsStore.getState().markDone(['a', 'c']);

    expect(
      useNewsStore
        .getState()
        .posts.map((p) => p.guid)
        .sort()
    ).toEqual(['a', 'b', 'c']);
    expect(useViewStore.getState().failure?.message).toMatch(/^Couldn't mark posts as done\./);
  });

  it('should keep the change when saving works', async () => {
    installTauriMocks({ set_news_read: () => undefined });

    await useNewsStore.getState().setRead(['a'], true);

    expect(useNewsStore.getState().posts.map((p) => p.read)).toEqual([true, true, false]);
    expect(useViewStore.getState().failure).toBeNull();
  });

  describe('bookmarks', () => {
    const bookmark = (guid: string) => useNewsStore.setState((state) => ({ posts: state.posts.map((p) => (p.guid === guid ? { ...p, bookmarked: true } : p)) }));
    const find = (guid: string) => useNewsStore.getState().posts.find((p) => p.guid === guid);

    it('should keep a bookmarked post, read and open in Bookmarked, when it is marked done there', async () => {
      installTauriMocks({ mark_news_done: () => undefined });
      bookmark('a');
      useViewStore.getState().openNewsList('bookmarked');
      useViewStore.getState().setNewsOpenId('a');

      await useNewsStore.getState().markDone(['a']);

      expect(find('a')).toMatchObject({ bookmarked: true, done: true, read: true });
      expect(useViewStore.getState().news).toMatchObject({ scope: 'bookmarked', openId: 'a' });
    });

    it('should close a bookmarked post that is marked done in All posts', async () => {
      installTauriMocks({ mark_news_done: () => undefined });
      bookmark('a');
      useViewStore.getState().setNewsOpenId('a');

      await useNewsStore.getState().markDone(['a']);

      expect(useViewStore.getState().news.openId).toBeNull();
    });

    it('should bring a bookmarked post back undone and unread when saving done fails', async () => {
      installTauriMocks({
        mark_news_done: () => {
          throw new Error('disk full');
        },
      });
      bookmark('a');

      await useNewsStore.getState().markDone(['a']);

      expect(useNewsStore.getState().posts).toHaveLength(3);
      expect(find('a')).toMatchObject({ bookmarked: true, done: false, read: false });
    });

    it('should remove the bookmark again and show the banner when saving fails', async () => {
      installTauriMocks({
        set_news_bookmarked: () => {
          throw new Error('disk full');
        },
      });

      await useNewsStore.getState().setBookmarked(['a'], true);

      expect(find('a')?.bookmarked).toBe(false);
      expect(useViewStore.getState().failure?.message).toMatch(/^Couldn't bookmark posts\./);
    });

    it('should show All posts once the last bookmark is removed', async () => {
      installTauriMocks({ set_news_bookmarked: () => undefined });
      bookmark('a');
      bookmark('b');
      useViewStore.getState().openNewsList('bookmarked');

      await useNewsStore.getState().setBookmarked(['a'], false);
      expect(useViewStore.getState().news.scope).toBe('bookmarked');

      await useNewsStore.getState().setBookmarked(['b'], false);
      expect(useViewStore.getState().news.scope).toBeNull();
    });
  });

  describe('holding a scheduled check on the news screen', () => {
    const check: NewsCheck = { at: '2026-01-02T00:00:00Z', ok: true, nextAt: '2026-01-02T04:00:00Z' };
    const fetched = [post('n', false), post('r', true), post('a', false), post('b', true), post('c', false)];
    const emitCheck = (source: NewsChangeSource = 'schedule') => emitMockEvent('news-changed', { source });

    beforeEach(async () => {
      useWindowFocusStore.setState({ focused: true });
      useViewStore.setState({ screen: 'news' });
      usePreferencesStore.setState({ singleKeyShortcuts: false });
      vi.spyOn(announcer, 'announce').mockImplementation(() => {});
      installTauriMocks({ get_news: () => ({ posts: fetched, hasUnseen: true, lastCheck: check }), mark_news_seen: () => undefined, set_news_read: () => undefined, mark_news_done: () => undefined, set_news_bookmarked: () => undefined });
      await useNewsStore.getState().subscribe();
    });

    it('should keep the shown posts, count unread posts the list lacks, and apply the last check at once', async () => {
      await emitCheck();

      await vi.waitFor(() => expect(useNewsStore.getState().incoming).toEqual(fetched));
      expect(useNewsStore.getState().posts.map((p) => p.guid)).toEqual(['a', 'b', 'c']);
      expect(useNewsStore.getState().newPostGuids()).toEqual(['n']);
      expect(useNewsStore.getState().lastCheck).toEqual(check);
    });

    it.each<[string, NewsChangeSource, () => void]>([
      ['a Refresh check', 'refresh', () => undefined],
      ['an unfocused window', 'schedule', () => useWindowFocusStore.setState({ focused: false })],
      ['another screen', 'schedule', () => useViewStore.setState({ screen: 'inbox' })],
      ['an empty list', 'schedule', () => useNewsStore.setState({ posts: [] })],
    ])('should show the posts at once for %s', async (_, source, arrange) => {
      arrange();

      await emitCheck(source);

      await vi.waitFor(() => expect(useNewsStore.getState().posts).toEqual(fetched));
      expect(useNewsStore.getState().incoming).toBeNull();
    });

    it('should announce new posts once, until another new post arrives', async () => {
      await emitCheck();
      await vi.waitFor(() => expect(announcer.announce).toHaveBeenCalledWith('1 new post. Go to Account and updates to load them.'));
      await emitCheck();
      await new Promise((settled) => setTimeout(settled, 0));

      expect(announcer.announce).toHaveBeenCalledTimes(1);
    });

    it('should keep read, done, and bookmark changes made while posts are held when they load', async () => {
      await emitCheck();
      await vi.waitFor(() => expect(useNewsStore.getState().incoming).not.toBeNull());

      await useNewsStore.getState().markDone(['a']);
      await useNewsStore.getState().setRead(['c'], true);
      await useNewsStore.getState().setBookmarked(['c'], true);
      useNewsStore.getState().showHeld();

      const { posts } = useNewsStore.getState();
      expect(posts.map((p) => p.guid)).toEqual(['n', 'r', 'b', 'c']);
      expect(posts.find((p) => p.guid === 'c')).toMatchObject({ read: true, bookmarked: true });
    });
  });
});
