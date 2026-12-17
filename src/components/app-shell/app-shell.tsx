import { useEffect, useRef, type ReactNode } from 'react';
import { Stack } from '@primer/react';
import { Group, Panel, Separator, useDefaultLayout } from 'react-resizable-panels';
import { checkNow } from '../../ipc/commands';
import { useGithubStatusStore } from '../../store/github-status-store';
import { useNewsStore } from '../../store/news-store';
import { useInboxStore } from '../../store/inbox-store';
import { useSessionStore } from '../../store/session-store';
import { useQueueFailingStore } from '../../store/queue-failing-store';
import { useSyncStore } from '../../store/sync-store';
import { useWindowFocusStore } from '../../store/window-focus-store';
import { useViewStore } from '../../store/view-store';
import { useWindowVisibilityStore } from '../../store/window-visibility-store';
import { NewsList } from '../news/news-list';
import { NewsNav } from '../news/news-nav';
import { NewsPostPane } from '../news/news-post-pane';
import { ConversationPane } from '../conversation/conversation-pane';
import { HiddenHeading } from '../hidden-heading';
import { NavTree } from '../nav-tree/nav-tree';
import { DeleteMergedBranchesDialog } from '../thread-list/delete-merged-branches';
import { ThreadList } from '../thread-list/thread-list';
import { AppBanners } from './app-banners';
import { InboxUpdates } from './inbox-updates';
import styles from './app-shell.module.css';
import { GithubStatusButton } from './github-status-button';
import { SyncControl } from './sync-control';

type AppShellProps = {
  /** Pinned at the bottom of the navigation panel. */
  navFooter?: ReactNode;
  onReplaceToken?: (trigger: HTMLElement) => void;
};

function layoutStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  return {
    getItem: (key) => {
      try {
        return localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    setItem: (key, value) => {
      try {
        localStorage.setItem(key, value);
      } catch {
        // Widths are not saved when storage is unavailable.
      }
    },
  };
}

const storage = layoutStorage();

export function AppShell({ navFooter, onReplaceToken }: AppShellProps) {
  const session = useSessionStore((state) => state.session);
  const inNews = useViewStore((state) => state.screen === 'news');
  const refreshRef = useRef<HTMLButtonElement>(null);
  const mainLayout = useDefaultLayout({ id: 'main-panels', storage });
  const contentLayout = useDefaultLayout({ id: 'content-panels', storage });

  useEffect(() => {
    const unlistenSync = useSyncStore.getState().subscribe();
    const unlistenInbox = useInboxStore.getState().subscribe();
    const unlistenQueue = useQueueFailingStore.getState().subscribe();
    const unlistenNews = useNewsStore.getState().subscribe();
    const unlistenGithubStatus = useGithubStatusStore.getState().subscribe();
    void useGithubStatusStore
      .getState()
      .load()
      .catch(() => undefined);
    void useNewsStore
      .getState()
      .load()
      .catch(() => undefined);
    void useInboxStore
      .getState()
      .load()
      .then((snapshot) => {
        useSyncStore.getState().applySnapshot(snapshot);
        useQueueFailingStore.getState().applySnapshot(snapshot);
      })
      .catch(() => undefined);
    return () => {
      void unlistenSync.then((stop) => stop());
      void unlistenInbox.then((stop) => stop());
      void unlistenQueue.then((stop) => stop());
      void unlistenNews.then((stop) => stop());
      void unlistenGithubStatus.then((stop) => stop());
    };
  }, []);

  useEffect(() => {
    const unlisten = useWindowFocusStore.getState().subscribe();
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, []);

  useEffect(() => {
    const unlisten = useWindowVisibilityStore.getState().subscribe();
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, []);

  useEffect(() => {
    function handleOnline() {
      void checkNow().catch(() => undefined);
    }
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, []);

  if (!session) {
    return null;
  }

  const footer = (
    <section aria-label="Account and inbox updates" className={styles.navFooter}>
      <Stack direction="vertical" gap="none">
        <InboxUpdates />
        <Stack direction="horizontal" align="center" gap="cozy" padding="condensed">
          {navFooter ? <div className={styles.account}>{navFooter}</div> : null}
          <Stack direction="horizontal" align="center" gap="condensed" className={styles.buttons}>
            <GithubStatusButton />
            <SyncControl refreshRef={refreshRef} />
          </Stack>
        </Stack>
      </Stack>
    </section>
  );

  const threadsAndConversation = (
    <Group className={styles.group} orientation="horizontal" defaultLayout={contentLayout.defaultLayout} onLayoutChanged={contentLayout.onLayoutChanged}>
      <Panel id="list" defaultSize="45%" minSize="26rem" maxSize="65%">
        {inNews ? (
          <section id="news-list" data-pane="list" tabIndex={-1} aria-label="News posts" className={styles.region}>
            <NewsList />
          </section>
        ) : (
          <section id="thread-list" data-pane="list" tabIndex={-1} aria-label="Thread list" className={styles.region}>
            <ThreadList />
          </section>
        )}
      </Panel>
      <Separator className={styles.separator} />
      <Panel id="conversation" defaultSize="55%" minSize="20rem">
        {inNews ? (
          <section id="news-post-pane" data-pane="content" tabIndex={-1} aria-label="News post" className={styles.region}>
            <NewsPostPane />
          </section>
        ) : (
          <section id="conversation-pane" data-pane="content" tabIndex={-1} aria-label="Conversation" className={styles.region}>
            <ConversationPane onUseToken={onReplaceToken} />
          </section>
        )}
      </Panel>
    </Group>
  );

  return (
    <div className={styles.shell}>
      <HiddenHeading level="h1">{inNews ? 'GitHub news' : 'GitHub inbox'}</HiddenHeading>
      <AppBanners session={session} onReplaceToken={onReplaceToken} onBannerDismissed={() => refreshRef.current?.focus()} />
      <Group className={styles.group} orientation="horizontal" defaultLayout={mainLayout.defaultLayout} onLayoutChanged={mainLayout.onLayoutChanged}>
        <Panel id="nav" defaultSize="20%" minSize="15rem" maxSize="40%">
          <div className={styles.nav}>
            <nav aria-label={inNews ? 'News navigation' : 'Inbox navigation'} data-pane="navigation" className={styles.navBody}>
              <HiddenHeading level="h2">{inNews ? 'News sources' : 'Navigation groups'}</HiddenHeading>
              {inNews ? <NewsNav /> : <NavTree />}
            </nav>
            {footer}
          </div>
        </Panel>
        <Separator className={styles.separator} />
        <Panel id="content" minSize="46.25rem">
          <main className={styles.main}>{threadsAndConversation}</main>
        </Panel>
      </Group>
      <DeleteMergedBranchesDialog />
    </div>
  );
}
