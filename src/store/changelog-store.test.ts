import { beforeEach, describe, expect, it } from 'vitest';
import type { ChangelogPost } from '../ipc/bindings/ChangelogPost';
import { installTauriMocks } from '../test/tauri-mocks';
import { useChangelogStore } from './changelog-store';
import { useViewStore } from './view-store';

function post(guid: string, read: boolean): ChangelogPost {
  return { guid, title: guid, url: `https://github.blog/changelog/${guid}`, publishedAt: '2026-01-01T00:00:00Z', kind: null, products: [], read };
}

describe('changelog store', () => {
  beforeEach(() => {
    useViewStore.setState(useViewStore.getInitialState(), true);
    useChangelogStore.setState({ ...useChangelogStore.getInitialState(), posts: [post('a', false), post('b', true), post('c', false)] }, true);
  });

  it('should revert only the posts it changed and show the banner when saving fails', async () => {
    installTauriMocks({
      set_changelog_read: () => {
        throw new Error('disk full');
      },
    });

    await useChangelogStore.getState().setRead(['a', 'b'], true);

    expect(useChangelogStore.getState().posts.map((p) => p.read)).toEqual([false, true, false]);
    expect(useViewStore.getState().failure?.message).toMatch(/^Couldn't mark posts as read\./);
  });

  it('should close the open post and drop it from the selection when it is marked done', async () => {
    installTauriMocks({ mark_changelog_done: () => undefined });
    useViewStore.getState().setChangelogOpenId('a');
    useViewStore.getState().setChangelogSelection(new Set(['a', 'c']));

    await useChangelogStore.getState().markDone(['a']);

    expect(useChangelogStore.getState().posts.map((p) => p.guid)).toEqual(['b', 'c']);
    expect(useViewStore.getState().changelog.openId).toBeNull();
    expect(useViewStore.getState().changelog.selection).toEqual(new Set(['c']));
  });

  it('should put done posts back and show the banner when saving fails', async () => {
    installTauriMocks({
      mark_changelog_done: () => {
        throw new Error('disk full');
      },
    });

    await useChangelogStore.getState().markDone(['a', 'c']);

    expect(
      useChangelogStore
        .getState()
        .posts.map((p) => p.guid)
        .sort()
    ).toEqual(['a', 'b', 'c']);
    expect(useViewStore.getState().failure?.message).toMatch(/^Couldn't mark posts as done\./);
  });

  it('should keep the change when saving works', async () => {
    installTauriMocks({ set_changelog_read: () => undefined });

    await useChangelogStore.getState().setRead(['a'], true);

    expect(useChangelogStore.getState().posts.map((p) => p.read)).toEqual([true, true, false]);
    expect(useViewStore.getState().failure).toBeNull();
  });
});
