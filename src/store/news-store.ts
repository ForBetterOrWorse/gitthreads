import { create } from 'zustand';
import { keyForAction } from '../keyboard/shortcut-keys';
import { getNews, markNewsDone, markNewsSeen, setNewsBookmarked, setNewsRead } from '../ipc/commands';
import type { NewsCheck } from '../ipc/bindings/NewsCheck';
import type { NewsPost } from '../ipc/bindings/NewsPost';
import { onNewsChanged } from '../ipc/events';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { describeLocalFailure } from '../components/feedback/github-errors';
import { announce } from '../components/live-region/announce';
import { postsInScope } from '../news/select-posts';
import { usePreferencesStore } from './preferences-store';
import { useViewStore } from './view-store';
import { useWindowFocusStore } from './window-focus-store';

function newPostsMessage(count: number, loadNewKey: string | null): string {
  const subject = `${count} new ${count === 1 ? 'post' : 'posts'}`;
  return loadNewKey !== null ? `${subject}. Press ${loadNewKey.toUpperCase()} to load them.` : `${subject}. Go to Account and updates to load them.`;
}

type NewsState = {
  /** The posts the screen shows. A Done post is in Bookmarked only. One that lost its bookmark is in no list, and stays here until the next load so the open post doesn't vanish. */
  posts: NewsPost[];
  /** The newest posts while a scheduled check's changes are held back on the news screen, else `null`. */
  incoming: NewsPost[] | null;
  /** The new posts already announced, so the same posts never announce twice. Emptied whenever `incoming` clears. */
  announcedNew: Set<string>;
  /** The guids of the held posts that are unread and absent from `posts`, newest first. */
  newPostGuids: () => string[];
  /** Shows the held posts and marks every stored post as seen. Does nothing while no post is held. Leaves navigation and focus to the caller. */
  showHeld: () => void;
  hasUnseen: boolean;
  lastCheck: NewsCheck | null;
  loaded: boolean;
  /** The last `load` failed. */
  loadFailed: boolean;
  load: () => Promise<void>;
  subscribe: () => Promise<UnlistenFn>;
  /** Shows the news screen with any held posts, and marks its posts as seen. */
  open: () => void;
  /** Applies at once and reverts these posts if the change is not saved. Skips Done posts. */
  setRead: (guids: string[], read: boolean) => Promise<void>;
  /** Applies at once and reverts these posts if the change is not saved. */
  setBookmarked: (guids: string[], bookmarked: boolean) => Promise<void>;
  /** Takes the posts out of every list but Bookmarked at once, and puts them back if the change is not saved. Skips posts that are Done already. */
  markDone: (guids: string[]) => Promise<void>;
};

/** Shows the held posts, if any, and marks every stored post as seen. */
function showAllAsSeen() {
  useNewsStore.setState((state) => ({ posts: state.incoming ?? state.posts, incoming: null, announcedNew: new Set(), hasUnseen: false }));
  void markNewsSeen();
}

/** Sets one flag on the posts at once, on the held posts too, so loading them doesn't undo it. Returns a function that puts the old values back. */
function setFlag(guids: string[], flag: 'read' | 'bookmarked', value: boolean): () => void {
  const targets = new Set(guids);
  const previous = new Map(
    useNewsStore
      .getState()
      .posts.filter((post) => targets.has(post.guid))
      .map((post) => [post.guid, post[flag]])
  );
  const update = (posts: NewsPost[], valueOf: (guid: string) => boolean) => posts.map((post) => (previous.has(post.guid) ? { ...post, [flag]: valueOf(post.guid) } : post));
  const apply = (valueOf: (guid: string) => boolean) => useNewsStore.setState((state) => ({ posts: update(state.posts, valueOf), incoming: state.incoming && update(state.incoming, valueOf) }));
  apply(() => value);
  return () => apply((guid) => previous.get(guid) ?? value);
}

export const useNewsStore = create<NewsState>()((set, get) => ({
  posts: [],
  incoming: null,
  announcedNew: new Set(),
  newPostGuids: () => {
    const { posts, incoming } = get();
    if (incoming === null) {
      return [];
    }
    const shown = new Set(posts.map((post) => post.guid));
    return incoming.filter((post) => !post.read && !shown.has(post.guid)).map((post) => post.guid);
  },
  showHeld: () => {
    if (get().incoming !== null) {
      showAllAsSeen();
    }
  },
  hasUnseen: false,
  lastCheck: null,
  loaded: false,
  loadFailed: false,
  load: async () => {
    try {
      const { posts, hasUnseen, lastCheck } = await getNews();
      set({ posts, incoming: null, announcedNew: new Set(), hasUnseen, lastCheck, loaded: true, loadFailed: false });
    } catch (error) {
      set({ loaded: true, loadFailed: true });
      throw error;
    }
  },
  subscribe: () =>
    onNewsChanged(async ({ source }) => {
      // Holding keeps rows still under a reader. Off the news screen or with an empty list nobody is reading them, and after Refresh the user asked for the change.
      const holding = source === 'schedule' && useWindowFocusStore.getState().focused && useViewStore.getState().screen === 'news' && postsInScope(get().posts, useViewStore.getState().news.scope).length > 0;
      if (!holding) {
        await get()
          .load()
          .catch(() => undefined);
        return;
      }
      let news;
      try {
        news = await getNews();
      } catch {
        // The next check reloads; announcing posts the list cannot load would mislead.
        return;
      }
      // The last check drives the empty state, so only the posts wait.
      set({ incoming: news.posts, hasUnseen: news.hasUnseen, lastCheck: news.lastCheck });
      const found = get().newPostGuids();
      if (found.some((guid) => !get().announcedNew.has(guid))) {
        set({ announcedNew: new Set(found) });
        announce(newPostsMessage(found.length, usePreferencesStore.getState().singleKeyShortcuts ? keyForAction('loadNew') : null));
      }
    }),
  open: () => {
    useViewStore.setState({ screen: 'news' });
    showAllAsSeen();
  },
  setRead: async (guids, read) => {
    const targets = new Set(guids);
    const marked = get()
      .posts.filter((post) => targets.has(post.guid) && !post.done)
      .map((post) => post.guid);
    if (marked.length === 0) {
      return;
    }
    const revert = setFlag(marked, 'read', read);
    try {
      await setNewsRead(marked, read);
    } catch {
      revert();
      useViewStore.getState().setFailure({ message: describeLocalFailure(read ? 'read' : 'unread', 'posts') });
    }
  },
  setBookmarked: async (guids, bookmarked) => {
    const targets = new Set(guids);
    const changed = get().posts.filter((post) => targets.has(post.guid) && post.bookmarked !== bookmarked);
    if (changed.length === 0) {
      return;
    }
    const changedGuids = changed.map((post) => post.guid);
    const revert = setFlag(changedGuids, 'bookmarked', bookmarked);
    try {
      await setNewsBookmarked(changedGuids, bookmarked);
      announce(`${bookmarked ? 'Bookmarked' : 'Removed bookmark'}: ${changed.length === 1 ? changed[0].title : `${changed.length} posts`}`);
    } catch {
      revert();
      useViewStore.getState().setFailure({ message: describeLocalFailure(bookmarked ? 'bookmark' : 'unbookmark', 'posts') });
    }
  },
  markDone: async (guids) => {
    const requested = new Set(guids);
    const marked = new Map(
      get()
        .posts.filter((post) => requested.has(post.guid) && !post.done)
        .map((post) => [post.guid, post])
    );
    if (marked.size === 0) {
      return;
    }
    // The held posts change too, so loading them doesn't bring the posts back.
    const apply = (posts: NewsPost[]) => posts.filter((post) => !marked.has(post.guid) || post.bookmarked).map((post) => (marked.has(post.guid) ? { ...post, done: true, read: true } : post));
    set((state) => ({ posts: apply(state.posts), incoming: state.incoming && apply(state.incoming) }));
    const view = useViewStore.getState();
    const { selection, openId, scope } = view.news;
    const listed = new Set(postsInScope(get().posts, scope).map((post) => post.guid));
    const left = (guid: string) => marked.has(guid) && !listed.has(guid);
    if (openId !== null && left(openId)) {
      view.setNewsOpenId(null);
    }
    if ([...selection].some(left)) {
      view.setNewsSelection(new Set([...selection].filter((guid) => !left(guid))));
    }
    const titles = [...marked.values()].map((post) => post.title);
    try {
      await markNewsDone([...marked.keys()]);
      announce(`Marked as done: ${titles.length === 1 ? titles[0] : `${titles.length} posts`}`);
    } catch {
      // A post still in the list, or loaded again meanwhile, only gets its flags back.
      const restore = (posts: NewsPost[]) => {
        const shown = new Set(posts.map((post) => post.guid));
        const reverted = posts.map((post) => {
          const original = marked.get(post.guid);
          return original === undefined ? post : { ...post, done: false, read: original.read };
        });
        return [...reverted, ...[...marked.values()].filter((post) => !shown.has(post.guid))];
      };
      set((state) => ({ posts: restore(state.posts), incoming: state.incoming && restore(state.incoming) }));
      useViewStore.getState().setFailure({ message: describeLocalFailure('done', 'posts') });
    }
  },
}));

// The left pane's Bookmarked row goes with the last bookmark, whatever removed it, so the open list moves to All posts.
useNewsStore.subscribe((state, previous) => {
  if (state.posts !== previous.posts && useViewStore.getState().news.scope === 'bookmarked' && postsInScope(state.posts, 'bookmarked').length === 0) {
    useViewStore.getState().setNewsScope(null);
  }
});
