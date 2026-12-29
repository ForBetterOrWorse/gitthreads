import { useEffect, useRef, type ReactNode } from 'react';
import { Stack } from '@primer/react';
import { Group, Panel, Separator, useDefaultLayout, usePanelRef, type Layout, type LayoutChangedMeta } from 'react-resizable-panels';
import { focusAfterLastInput, focusPane, navEntry } from '../../hooks/focus-pane';
import { checkNow } from '../../ipc/commands';
import { useGithubStatusStore } from '../../store/github-status-store';
import { useNewsStore } from '../../store/news-store';
import { useInboxStore } from '../../store/inbox-store';
import { useSessionStore } from '../../store/session-store';
import { rememberSidebarWidth, SIDEBAR_MIN_SIZE, useSidebarCollapseStore } from '../../store/sidebar-collapse-store';
import { useQueueFailingStore } from '../../store/queue-failing-store';
import { useSyncStore } from '../../store/sync-store';
import { useWindowFocusStore } from '../../store/window-focus-store';
import { useViewStore } from '../../store/view-store';
import { useWindowVisibilityStore } from '../../store/window-visibility-store';
import { NewsList } from '../news/news-list';
import { NewsNav } from '../news/news-nav';
import { NewsPostPane } from '../news/news-post-pane';
import { NewsStrip } from '../news/news-strip';
import { ConversationPane } from '../conversation/conversation-pane';
import { HiddenHeading } from '../hidden-heading';
import { ScrollContent } from '../scroll-content/scroll-content';
import { NavStrip } from '../nav-strip/nav-strip';
import { NavToolbar } from '../nav-strip/nav-toolbar';
import { NavTree } from '../nav-tree/nav-tree';
import { DeleteMergedBranchesDialog } from '../thread-list/delete-merged-branches';
import { ThreadList } from '../thread-list/thread-list';
import { AppBanners } from './app-banners';
import { FooterUpdates } from './footer-updates';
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

/** How long each phase lasts. `snap` matches its transition length in `app-shell.module.css`, and `settle` leaves room for a few of its shorter ones. */
const SNAP_PHASE_MS = { snap: 200, settle: 200 };

export function AppShell({ navFooter, onReplaceToken }: AppShellProps) {
  const session = useSessionStore((state) => state.session);
  const inNews = useViewStore((state) => state.screen === 'news');
  const refreshRef = useRef<HTMLButtonElement>(null);
  const mainLayout = useDefaultLayout({ id: 'main-panels', storage });
  const contentLayout = useDefaultLayout({ id: 'content-panels', storage });
  const collapsed = useSidebarCollapseStore((state) => state.collapsed);
  const snapPhase = useSidebarCollapseStore((state) => state.snapPhase);
  const navPanelRef = usePanelRef();
  const contentPanelRef = usePanelRef();
  const navRef = useRef<HTMLElement>(null);
  const restoreNavFocusRef = useRef(false);

  // Runs after the new content has rendered, so there is something to move focus to.
  useEffect(() => {
    if (!restoreNavFocusRef.current) {
      return;
    }
    restoreNavFocusRef.current = false;
    if (collapsed) {
      focusAfterLastInput(navEntry(navRef.current));
    } else {
      // The tree expands the rows above the current one after it mounts, so the current row can be missing until the next frame.
      requestAnimationFrame(() => focusPane('navigation'));
    }
  }, [collapsed]);

  // Timed instead of waiting for the transition to end, because a drag that continues past the snap would keep restarting it and lag behind the pointer. A second snap restarts the time.
  useEffect(() => {
    if (snapPhase === null) {
      return undefined;
    }
    const timer = setTimeout(() => useSidebarCollapseStore.getState().advanceSnap(), SNAP_PHASE_MS[snapPhase]);
    return () => clearTimeout(timer);
  }, [snapPhase, collapsed]);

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

  // Called on each step of a drag, so the sidebar's content switches as the panel snaps.
  function handleMainLayoutChange() {
    const panel = navPanelRef.current!;
    // Read before the mirror changes, because re-rendering removes the focused element and drops focus to the page body.
    if (panel.isCollapsed() !== useSidebarCollapseStore.getState().collapsed) {
      restoreNavFocusRef.current = navRef.current?.contains(document.activeElement) === true;
    }
    useSidebarCollapseStore.getState().mirror(panel);
  }

  // Called once a drag is released or the window resized, so a drag that collapses the sidebar doesn't save the minimum width it passed through.
  function handleMainLayoutChanged(layout: Layout, meta: LayoutChangedMeta) {
    // The library would save the requested layout, whose percentages can date from a larger window. Restored in a smaller one, they could fall below the snap point and open the app with the sidebar collapsed.
    mainLayout.onLayoutChanged(layout, { ...meta, requestedLayout: undefined });
    const panel = navPanelRef.current!;
    if (!panel.isCollapsed()) {
      // The panels still measure their old sizes here, but those add up to the same total.
      const total = panel.getSize().inPixels + contentPanelRef.current!.getSize().inPixels;
      rememberSidebarWidth((layout.nav / 100) * total);
    }
  }

  // Keyed, so the collapsed order moves the controls instead of remounting them, and a focused one keeps focus.
  const account = navFooter ? (
    <div key="account" className={collapsed ? undefined : styles.account}>
      {navFooter}
    </div>
  ) : null;
  const status = <GithubStatusButton key="status" />;
  const refresh = <SyncControl key="refresh" refreshRef={refreshRef} />;
  const buttons = (
    <Stack key="buttons" direction={collapsed ? 'vertical' : 'horizontal'} align="center" gap="condensed" className={styles.buttons}>
      {collapsed ? [refresh, status] : [status, refresh]}
    </Stack>
  );
  const footer = (
    <section aria-label="Account and updates" className={styles.navFooter}>
      <NavToolbar label="Sidebar actions" orientation={collapsed ? 'vertical' : 'horizontal'} align={collapsed ? 'center' : 'stretch'} gap={collapsed ? 'condensed' : 'none'} paddingBlock={collapsed ? 'condensed' : 'none'}>
        <FooterUpdates />
        <Stack direction={collapsed ? 'vertical' : 'horizontal'} align="center" gap={collapsed ? 'condensed' : 'cozy'} padding={collapsed ? 'none' : 'condensed'}>
          {collapsed ? [buttons, account] : [account, buttons]}
        </Stack>
      </NavToolbar>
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
      <Group className={snapPhase === null ? styles.group : `${styles.group} ${styles[snapPhase]}`} orientation="horizontal" defaultLayout={mainLayout.defaultLayout} onLayoutChange={handleMainLayoutChange} onLayoutChanged={handleMainLayoutChanged}>
        {/* The collapsed width fits one icon button and its padding. The sidebar keeps its pixel width when the window resizes, because one that scaled with the window could shrink past the snap point and collapse on its own. */}
        <Panel id="nav" panelRef={navPanelRef} groupResizeBehavior="preserve-pixel-size" defaultSize="20%" minSize={SIDEBAR_MIN_SIZE} maxSize="40%" collapsible collapsedSize="3.5rem">
          <div className={styles.navClip}>
            <div className={collapsed ? `${styles.nav} ${styles.navCollapsed}` : `${styles.nav} ${styles.navOpen}`}>
              <nav ref={navRef} aria-label={inNews ? 'News navigation' : 'Inbox navigation'} data-pane="navigation" className={collapsed ? `${styles.navBody} ${styles.stripBody}` : styles.navBody}>
                <ScrollContent contentKey={`${inNews}:${collapsed}`}>
                  <HiddenHeading level="h2">{inNews ? 'News sources' : 'Navigation groups'}</HiddenHeading>
                  {collapsed ? inNews ? <NewsStrip /> : <NavStrip /> : inNews ? <NewsNav /> : <NavTree />}
                </ScrollContent>
              </nav>
              {footer}
            </div>
          </div>
        </Panel>
        <Separator className={styles.separator} />
        <Panel id="content" panelRef={contentPanelRef} minSize="46.25rem">
          <main className={styles.main}>{threadsAndConversation}</main>
        </Panel>
      </Group>
      <DeleteMergedBranchesDialog />
    </div>
  );
}
