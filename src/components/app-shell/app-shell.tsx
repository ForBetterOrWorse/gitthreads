import { useEffect, useRef, type ReactNode } from 'react';
import { Stack } from '@primer/react';
import { Group, Panel, Separator, useDefaultLayout } from 'react-resizable-panels';
import { checkNow } from '../../ipc/commands';
import { useInboxStore } from '../../store/inbox-store';
import { useSessionStore } from '../../store/session-store';
import { useSyncStore } from '../../store/sync-store';
import { useWindowFocusStore } from '../../store/window-focus-store';
import { useWindowVisibilityStore } from '../../store/window-visibility-store';
import { ConversationPane } from '../conversation/conversation-pane';
import { NavTree } from '../nav-tree/nav-tree';
import { ThreadList } from '../thread-list/thread-list';
import { AppBanners } from './app-banners';
import { InboxUpdates } from './inbox-updates';
import styles from './app-shell.module.css';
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
  const syncStatus = useSyncStore((state) => state.syncStatus);
  const refreshRef = useRef<HTMLButtonElement>(null);
  const mainLayout = useDefaultLayout({ id: 'main-panels', storage });
  const contentLayout = useDefaultLayout({ id: 'content-panels', storage });

  useEffect(() => {
    const { load, subscribe } = useSyncStore.getState();
    const unlisten = subscribe();
    void load().catch(() => undefined);
    return () => {
      void unlisten.then((stop) => stop());
    };
  }, []);

  useEffect(() => {
    const { load, subscribe } = useInboxStore.getState();
    const unlisten = subscribe();
    void load().catch(() => undefined);
    return () => {
      void unlisten.then((stop) => stop());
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
          <SyncControl syncStatus={syncStatus} refreshRef={refreshRef} />
        </Stack>
      </Stack>
    </section>
  );

  const threadsAndConversation = (
    <Group className={styles.group} orientation="horizontal" defaultLayout={contentLayout.defaultLayout} onLayoutChanged={contentLayout.onLayoutChanged}>
      <Panel id="list" defaultSize="45%" minSize="16rem" maxSize="65%">
        <section id="thread-list" tabIndex={-1} aria-label="Thread list" className={styles.region}>
          <ThreadList />
        </section>
      </Panel>
      <Separator className={styles.separator} />
      <Panel id="conversation" defaultSize="55%" minSize="20rem">
        <section id="conversation-pane" tabIndex={-1} aria-label="Conversation" className={styles.region}>
          <ConversationPane onUseToken={onReplaceToken} />
        </section>
      </Panel>
    </Group>
  );

  return (
    <div className={styles.shell}>
      <AppBanners session={session} syncStatus={syncStatus} onReplaceToken={onReplaceToken} onNoExpiryDismissed={() => refreshRef.current?.focus()} />
      <Group className={styles.group} orientation="horizontal" defaultLayout={mainLayout.defaultLayout} onLayoutChanged={mainLayout.onLayoutChanged}>
        <Panel id="nav" defaultSize="20%" minSize="12rem" maxSize="40%">
          <div className={styles.nav}>
            <nav aria-label="Inbox navigation" className={styles.navBody}>
              <NavTree />
            </nav>
            {footer}
          </div>
        </Panel>
        <Separator className={styles.separator} />
        <Panel id="content" minSize="36rem">
          <main className={styles.main}>{threadsAndConversation}</main>
        </Panel>
      </Group>
    </div>
  );
}
