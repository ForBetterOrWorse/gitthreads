import { create } from 'zustand';
import { getNews, markNewsDone, markNewsSeen, setNewsRead } from '../ipc/commands';
import type { NewsCheck } from '../ipc/bindings/NewsCheck';
import type { NewsPost } from '../ipc/bindings/NewsPost';
import { onNewsChanged } from '../ipc/events';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { describeLocalFailure } from '../components/feedback/github-errors';
import { announce } from '../components/live-region/announce';
import { usePreferencesStore } from './preferences-store';
import { useViewStore } from './view-store';
import { useWindowFocusStore } from './window-focus-store';

function newPostsMessage(count: number, singleKeyShortcuts: boolean): string {
  const subject = `${count} new ${count === 1 ? 'post' : 'posts'}`;
  return singleKeyShortcuts ? `${subject}. Press N to load them.` : `${subject}. Go to Account and updates to load them.`;
}

type NewsState = {
  /** The posts the screen shows. */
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
  load: () => Promise<void>;
  subscribe: () => Promise<UnlistenFn>;
  /** Shows the news screen with any held posts, and marks its posts as seen. */
  open: () => void;
  /** Applies at once and reverts these posts if the change is not saved. */
  setRead: (guids: string[], read: boolean) => Promise<void>;
  /** Takes the posts out of the list at once, and puts them back if the change is not saved. */
  markDone: (guids: string[]) => Promise<void>;
};

/** Shows the held posts, if any, and marks every stored post as seen. */
function showAllAsSeen() {
  useNewsStore.setState((state) => ({ posts: state.incoming ?? state.posts, incoming: null, announcedNew: new Set(), hasUnseen: false }));
  void markNewsSeen();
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
  load: async () => {
    try {
      const { posts, hasUnseen, lastCheck } = await getNews();
      set({ posts, incoming: null, announcedNew: new Set(), hasUnseen, lastCheck, loaded: true });
    } catch (error) {
      set({ loaded: true });
      throw error;
    }
  },
  subscribe: () =>
    onNewsChanged(async ({ source }) => {
      // Holding keeps rows still under a reader. Off the news screen or with no posts shown nobody is reading them, and after Refresh the user asked for the change.
      const holding = source === 'schedule' && useWindowFocusStore.getState().focused && useViewStore.getState().screen === 'news' && get().posts.length > 0;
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
        announce(newPostsMessage(found.length, usePreferencesStore.getState().singleKeyShortcuts));
      }
    }),
  open: () => {
    useViewStore.setState({ screen: 'news' });
    showAllAsSeen();
  },
  setRead: async (guids, read) => {
    const targets = new Set(guids);
    const previous = new Map(
      get()
        .posts.filter((post) => targets.has(post.guid))
        .map((post) => [post.guid, post.read])
    );
    // The held posts get the change too, so loading them doesn't undo it.
    const update = (posts: NewsPost[], flag: (guid: string) => boolean) => posts.map((post) => (previous.has(post.guid) ? { ...post, read: flag(post.guid) } : post));
    const apply = (flag: (guid: string) => boolean) => set((state) => ({ posts: update(state.posts, flag), incoming: state.incoming && update(state.incoming, flag) }));
    apply(() => read);
    try {
      await setNewsRead(guids, read);
    } catch {
      apply((guid) => previous.get(guid) ?? read);
      useViewStore.getState().setFailure({ message: describeLocalFailure(read ? 'read' : 'unread', 'posts') });
    }
  },
  markDone: async (guids) => {
    const targets = new Set(guids);
    const removed = get().posts.filter((post) => targets.has(post.guid));
    if (removed.length === 0) {
      return;
    }
    // The held posts lose them too, so loading them doesn't bring them back.
    set((state) => ({ posts: state.posts.filter((post) => !targets.has(post.guid)), incoming: state.incoming && state.incoming.filter((post) => !targets.has(post.guid)) }));
    const view = useViewStore.getState();
    const { selection, openId } = view.news;
    if (openId !== null && targets.has(openId)) {
      view.setNewsOpenId(null);
    }
    if ([...selection].some((guid) => targets.has(guid))) {
      view.setNewsSelection(new Set([...selection].filter((guid) => !targets.has(guid))));
    }
    try {
      await markNewsDone(guids);
      announce(`Marked as done: ${removed.length === 1 ? removed[0].title : `${removed.length} posts`}`);
    } catch {
      // A post the list loaded again meanwhile is already back.
      const restore = (posts: NewsPost[]) => {
        const shown = new Set(posts.map((post) => post.guid));
        return [...posts, ...removed.filter((post) => !shown.has(post.guid))];
      };
      set((state) => ({ posts: restore(state.posts), incoming: state.incoming && restore(state.incoming) }));
      useViewStore.getState().setFailure({ message: describeLocalFailure('done', 'posts') });
    }
  },
}));
