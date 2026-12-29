import type { Thread } from '../ipc/bindings/Thread';
import { resolveItem } from '../inbox/select-items';
import { useGithubStatusStore } from './github-status-store';
import { useInboxStore } from './inbox-store';
import { useNewsStore } from './news-store';
import { useRestoreStore } from './restore-store';
import { useViewStore, type NewsView } from './view-store';
import { useWhatsNewStore } from './whats-new-store';

type ViewState = ReturnType<typeof useViewStore.getState>;
type KeptView = Pick<ViewState, 'screen' | 'statusReturnScreen' | 'nav' | 'filters' | 'query' | 'scope' | 'focusedId' | 'openId' | 'dividerSince' | 'markedRead' | 'expandedRuns'>;

/** The page's view as JSON. The same app version writes and reads it. */
type SavedView = {
  view: KeptView & { selection: string[]; news: Omit<NewsView, 'selection'> & { selection: string[] } };
  openedThread: Thread | null;
  /** The new page records the same running version, so it would not announce the update again. */
  announcement: ReturnType<typeof useWhatsNewStore.getState>['announcement'];
  listScroll: number;
  contentScroll: number;
};

function scrollOf(selector: string): number {
  return document.querySelector(selector)?.scrollTop ?? 0;
}

/** What a page that replaces this one needs to show the same view in the same place. */
export function saveView(): string {
  const { screen, statusReturnScreen, nav, filters, query, scope, selection, focusedId, openId, dividerSince, markedRead, expandedRuns, news } = useViewStore.getState();
  const saved: SavedView = {
    view: { screen, statusReturnScreen, nav, filters, query, scope, selection: [...selection], focusedId, openId, dividerSince, markedRead, expandedRuns, news: { ...news, selection: [...news.selection] } },
    openedThread: useInboxStore.getState().openedThread,
    announcement: useWhatsNewStore.getState().announcement,
    listScroll: scrollOf('[data-list-scroller]'),
    contentScroll: scrollOf('[data-pane-body]'),
  };
  return JSON.stringify(saved);
}

/**
 * Puts a saved view in place before the signed-in screens mount. It writes the state directly, because the actions that open
 * lists and items also clear choices, move focus, and mark things read or seen. What has gone since is dropped once the data
 * that would show it has been read.
 */
export function restoreView(text: string) {
  const { view, openedThread, announcement, listScroll, contentScroll } = JSON.parse(text) as SavedView;
  const open = view.screen === 'news' ? view.news.openId : view.openId;
  // Set first, so the stores' subscribers see a restore under way.
  useRestoreStore.setState({ loading: true, list: listScroll, content: open === null ? null : contentScroll });
  useInboxStore.setState({ openedThread });
  useWhatsNewStore.setState({ announcement });
  useViewStore.setState({ ...view, selection: new Set(view.selection), news: { ...view.news, selection: new Set(view.news.selection) } });
  void finishRestore();
}

function until<State>(store: { getState: () => State; subscribe: (listener: (state: State) => void) => () => void }, matches: (state: State) => boolean): Promise<void> {
  return new Promise((resolve) => {
    if (matches(store.getState())) {
      resolve();
      return;
    }
    const stop = store.subscribe((state) => {
      if (matches(state)) {
        stop();
        resolve();
      }
    });
  });
}

/** The app shell starts the inbox and news reads this waits for. Every read here is local, never a GitHub request. */
async function finishRestore() {
  const { screen } = useViewStore.getState();
  await Promise.all([
    // The list is looked up each time, because an alert can change it before the Done rows arrive.
    until(useInboxStore, (state) => state.snapshot !== null && (useViewStore.getState().nav.kind !== 'done' || state.doneThreads !== null || state.doneFailed)),
    until(useNewsStore, (state) => state.loaded),
    // The status page would otherwise show that the check failed until its read answers.
    screen === 'status'
      ? useGithubStatusStore
          .getState()
          .load()
          .catch(() => undefined)
      : undefined,
  ]);
  dropGoneThreads();
  dropGonePosts();
  const view = useViewStore.getState();
  const shown = view.screen === 'news' ? useNewsStore.getState().posts.some((post) => post.guid === view.news.openId) : view.openId !== null && resolveItem(useInboxStore.getState().lookupThreads(), view.openId) !== null;
  useRestoreStore.setState(shown ? { loading: false } : { loading: false, content: null });
}

/** A read that failed says nothing about what is gone. */
function dropGoneThreads() {
  const inbox = useInboxStore.getState();
  const view = useViewStore.getState();
  if (inbox.snapshot !== 'shown' || (view.nav.kind === 'done' && inbox.doneThreads === null)) {
    return;
  }
  const threads = inbox.lookupThreads();
  const exists = (key: string) => resolveItem(threads, key) !== null;
  useViewStore.setState({
    selection: new Set([...view.selection].filter(exists)),
    focusedId: view.focusedId !== null && exists(view.focusedId) ? view.focusedId : null,
    openId: view.openId !== null && exists(view.openId) ? view.openId : null,
  });
}

function dropGonePosts() {
  const { posts, loadFailed } = useNewsStore.getState();
  if (loadFailed) {
    return;
  }
  const guids = new Set(posts.map((post) => post.guid));
  const { news } = useViewStore.getState();
  useViewStore.setState({
    news: {
      ...news,
      selection: new Set([...news.selection].filter((guid) => guids.has(guid))),
      focusedId: news.focusedId !== null && guids.has(news.focusedId) ? news.focusedId : null,
      openId: news.openId !== null && guids.has(news.openId) ? news.openId : null,
    },
  });
}
