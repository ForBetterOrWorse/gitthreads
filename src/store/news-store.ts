import { create } from 'zustand';
import { getNews, markNewsDone, markNewsSeen, setNewsRead } from '../ipc/commands';
import type { NewsCheck } from '../ipc/bindings/NewsCheck';
import type { NewsPost } from '../ipc/bindings/NewsPost';
import { onNewsChanged } from '../ipc/events';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { describeLocalFailure } from '../components/feedback/github-errors';
import { announce } from '../components/live-region/announce';
import { useViewStore } from './view-store';

type NewsState = {
  posts: NewsPost[];
  hasUnseen: boolean;
  lastCheck: NewsCheck | null;
  loaded: boolean;
  load: () => Promise<void>;
  subscribe: () => Promise<UnlistenFn>;
  /** Shows the news screen and marks its posts as seen. */
  open: () => void;
  /** Applies at once and reverts these posts if the change is not saved. */
  setRead: (guids: string[], read: boolean) => Promise<void>;
  /** Takes the posts out of the list at once, and puts them back if the change is not saved. */
  markDone: (guids: string[]) => Promise<void>;
};

export const useNewsStore = create<NewsState>()((set, get) => ({
  posts: [],
  hasUnseen: false,
  lastCheck: null,
  loaded: false,
  load: async () => {
    try {
      const { posts, hasUnseen, lastCheck } = await getNews();
      set({ posts, hasUnseen, lastCheck, loaded: true });
    } catch (error) {
      set({ loaded: true });
      throw error;
    }
  },
  subscribe: () =>
    onNewsChanged(() => {
      void get()
        .load()
        .catch(() => undefined);
    }),
  open: () => {
    useViewStore.setState({ screen: 'news' });
    set({ hasUnseen: false });
    void markNewsSeen();
  },
  setRead: async (guids, read) => {
    const targets = new Set(guids);
    const previous = new Map(
      get()
        .posts.filter((post) => targets.has(post.guid))
        .map((post) => [post.guid, post.read])
    );
    const apply = (flag: (guid: string) => boolean) => set((state) => ({ posts: state.posts.map((post) => (previous.has(post.guid) ? { ...post, read: flag(post.guid) } : post)) }));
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
    set((state) => ({ posts: state.posts.filter((post) => !targets.has(post.guid)) }));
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
      set((state) => {
        const shown = new Set(state.posts.map((post) => post.guid));
        return { posts: [...state.posts, ...removed.filter((post) => !shown.has(post.guid))] };
      });
      useViewStore.getState().setFailure({ message: describeLocalFailure('done', 'posts') });
    }
  },
}));
