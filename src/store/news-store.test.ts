import { beforeEach, describe, expect, it } from 'vitest';
import type { NewsPost } from '../ipc/bindings/NewsPost';
import { installTauriMocks } from '../test/tauri-mocks';
import { useNewsStore } from './news-store';
import { useViewStore } from './view-store';

function post(guid: string, read: boolean): NewsPost {
  return { guid, source: 'changelog', title: guid, url: `https://github.blog/changelog/${guid}`, publishedAt: '2026-01-01T00:00:00Z', kind: null, labels: [], read };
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
});
