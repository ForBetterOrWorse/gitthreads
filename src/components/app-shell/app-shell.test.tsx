import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Thread } from '../../ipc/bindings/Thread';
import type { Session } from '../../ipc/bindings/Session';
import type { SyncStatus } from '../../ipc/bindings/SyncStatus';
import { useKeyboardShortcuts } from '../../hooks/use-keyboard-shortcuts';
import { useInboxStore } from '../../store/inbox-store';
import { usePreferencesStore } from '../../store/preferences-store';
import { useSessionStore } from '../../store/session-store';
import { useSidebarCollapseStore } from '../../store/sidebar-collapse-store';
import { useSyncStore } from '../../store/sync-store';
import { useViewStore } from '../../store/view-store';
import { emitMockEvent, installTauriMocks } from '../../test/tauri-mocks';
import { setAnnouncer } from '../live-region/announce';
import { AppShell } from './app-shell';
import { setReportedOnline } from '../../test/reported-connection';

const session: Session = { status: 'signedIn', account: null, authMethod: 'pat', tokenExpiresAt: '2099-01-01T00:00:00Z', mockMode: true };
const idle: SyncStatus = { state: 'idle', lastUpdatedAt: '2026-06-01T12:00:00Z', firstSyncLeft: null };

// jsdom has no layout, so the list's virtualizer reads its viewport size from `clientHeight`.
const originalHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 600 });
});
afterAll(() => {
  if (originalHeight) {
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalHeight);
  }
});

describe('AppShell', () => {
  beforeEach(() => {
    localStorage.clear();
    useSessionStore.setState({ session });
    useSyncStore.setState({ syncStatus: null });
    useViewStore.setState({ openId: null });
    installTauriMocks({ get_inbox: () => ({ threads: [], sync: idle, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }), check_now: () => undefined });
  });

  afterEach(() => {
    setAnnouncer(null);
  });

  it('should render the landmarks with the thread list and conversation inside main', async () => {
    render(<AppShell />);
    await vi.waitFor(() => expect(useSyncStore.getState().syncStatus).toEqual(idle));

    expect(screen.getByRole('navigation', { name: 'Inbox navigation' })).toBeInTheDocument();
    const main = screen.getByRole('main');
    expect(main).toContainElement(screen.getByRole('region', { name: 'Thread list' }));
    expect(main).toContainElement(screen.getByRole('region', { name: 'Conversation' }));
  });

  it('should put the account and inbox updates in a labeled region outside the navigation', async () => {
    render(<AppShell />);
    await vi.waitFor(() => expect(useSyncStore.getState().syncStatus).toEqual(idle));

    const footer = screen.getByRole('region', { name: 'Account and updates' });
    expect(screen.getByRole('navigation', { name: 'Inbox navigation' })).not.toContainElement(footer);
    expect(within(footer).getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
  });

  it('should load the inbox and render the navigation tree', async () => {
    useInboxStore.setState({ threads: [] });
    const thread = {
      id: '1',
      repoFullName: 'acme/web',
      orgLogin: 'acme',
      orgAvatarUrl: '',
      repoName: 'web',
      isPrivate: false,
      subjectType: 'Issue',
      title: 'T',
      number: 1,
      reason: 'mention',
      ownerType: 'organization',
      attention: [],
      isAuthor: false,
      advisoryId: null,
      deploymentRun: null,
      isFromViewerPr: false,
      ciOutcome: null,
      rowKey: '1',
      notificationIds: ['1'],
      canUnsubscribe: true,
      failedWorkflows: [],
      workflowsNeedApproval: false,
      openedByBot: false,
      subjectState: null,
      isDraft: false,
      closeReason: null,
      unread: true,
      updatedAt: '2026-06-01T12:00:00Z',
      activityAt: '2026-06-01T12:00:00Z',
      updates: [],
      bookmarked: false,
      reminder: null,
      unsubscribed: false,
      isDone: false,
      newSince: null,
      branchDeletable: false,
      authorLogin: null,
      authorAvatarUrl: null,
      authorAssociation: null,
      checkStatus: null,
    } satisfies Thread;
    installTauriMocks({ get_inbox: () => ({ threads: [thread], sync: idle, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }), check_now: () => undefined });
    render(<AppShell />);

    const nav = screen.getByRole('navigation', { name: 'Inbox navigation' });
    expect(within(nav).getByRole('tree', { name: 'Lists' })).toBeInTheDocument();
    expect(await within(nav).findByRole('treeitem', { name: 'acme, 1 unread' })).toBeInTheDocument();
  });

  it('should open a thread in the conversation pane and move focus to its body', async () => {
    const user = userEvent.setup();
    const thread = {
      id: 'a',
      repoFullName: 'acme/web',
      orgLogin: 'acme',
      orgAvatarUrl: '',
      repoName: 'web',
      isPrivate: false,
      subjectType: 'Issue',
      title: 'Crash on start',
      number: 7,
      reason: 'mention',
      ownerType: 'organization',
      attention: [],
      isAuthor: false,
      advisoryId: null,
      deploymentRun: null,
      isFromViewerPr: false,
      ciOutcome: null,
      rowKey: 'a',
      notificationIds: ['a'],
      canUnsubscribe: true,
      failedWorkflows: [],
      workflowsNeedApproval: false,
      openedByBot: false,
      subjectState: null,
      isDraft: false,
      closeReason: null,
      unread: false,
      updatedAt: '2026-06-01T12:00:00Z',
      activityAt: '2026-06-01T12:00:00Z',
      updates: [],
      bookmarked: true,
      reminder: null,
      unsubscribed: false,
      isDone: false,
      newSince: null,
      branchDeletable: false,
      authorLogin: null,
      authorAvatarUrl: null,
      authorAssociation: null,
      checkStatus: null,
    } satisfies Thread;
    installTauriMocks({
      get_inbox: () => ({ threads: [thread], sync: idle, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }),
      check_now: () => undefined,
      get_cached_conversation: () => null,
      fetch_conversation: () => ({
        threadId: 'a',
        kind: 'issue',
        title: 'Crash on start',
        number: 7,
        state: 'open',
        closeReason: null,
        htmlUrl: 'https://github.com/acme/web/issues/7',
        labels: [],
        items: [],
        branch: null,
        ciRun: null,
        projectEvents: { kind: 'hidden', count: 0 },
        repliesMissing: false,
        fetchedForUpdatedAt: thread.updatedAt,
      }),
    });
    useViewStore.setState({ nav: { kind: 'bookmarked' }, openId: null });
    render(<AppShell />);

    // jsdom has no layout, so a pointer click lands on the panel separator. Enter opens the focused row the same way.
    const row = await screen.findByRole('row', { name: /Crash on start/ });
    act(() => row.focus());
    await user.keyboard('{Enter}');
    const pane = screen.getByRole('region', { name: 'Conversation' });

    expect(await within(pane).findByRole('heading', { name: 'Crash on start #7' })).toBeInTheDocument();
    await waitFor(() => expect(within(pane).getByRole('region', { name: 'Crash on start #7' })).toHaveFocus());
  });

  it('should move focus to the refresh button when the no-expiration banner is dismissed', async () => {
    const user = userEvent.setup();
    useSessionStore.setState({ session: { ...session, tokenExpiresAt: null } });
    render(<AppShell />);

    await user.click(screen.getByRole('button', { name: 'Dismiss banner' }));

    expect(screen.getByRole('button', { name: 'Refresh' })).toHaveFocus();
  });

  it('should check for updates when the browser comes back online', async () => {
    const checkNow = vi.fn();
    installTauriMocks({ get_inbox: () => ({ threads: [], sync: idle, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }), check_now: checkNow });
    render(<AppShell />);

    act(() => {
      window.dispatchEvent(new Event('online'));
    });

    await vi.waitFor(() => expect(checkNow).toHaveBeenCalledOnce());
  });

  it('should announce offline, online, and rate limit changes but not the initial status', async () => {
    setReportedOnline(false);
    const announcer = vi.fn();
    setAnnouncer(announcer);
    render(<AppShell />);
    await vi.waitFor(() => expect(useSyncStore.getState().syncStatus).toEqual(idle));
    expect(announcer).not.toHaveBeenCalled();

    await emitMockEvent('sync-status', { ...idle, state: 'offline' });
    await vi.waitFor(() => expect(announcer).toHaveBeenLastCalledWith("You're offline. Check your internet connection. GitThreads will update your inbox when you're back online."));
    await emitMockEvent('sync-status', idle);
    await vi.waitFor(() => expect(announcer).toHaveBeenLastCalledWith('Back online.'));
    await emitMockEvent('rate-limit-hold', { resumeAt: new Date(Date.now() + 60 * 60_000).toISOString() });

    await vi.waitFor(() => expect(announcer).toHaveBeenLastCalledWith(expect.stringMatching(/^GitHub's rate limit was reached\. You don't need to do anything\. GitThreads will try again at /)));
  });

  it('should put the sync status and refresh button in the navigation footer', () => {
    render(<AppShell navFooter={<button type="button">Account</button>} />);

    const footer = screen.getByRole('region', { name: 'Account and updates' });
    expect(footer).toContainElement(screen.getByRole('button', { name: 'Account' }));
    expect(footer).toContainElement(screen.getByRole('button', { name: 'Refresh' }));
  });
});

describe('AppShell sidebar collapse', () => {
  // The panels compute no layout while their width reads as zero, which jsdom always reports.
  const originalWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!;
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 1000 });
  });
  afterAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalWidth);
  });

  beforeEach(() => {
    localStorage.clear();
    useSessionStore.setState({ session });
    useSidebarCollapseStore.setState({ collapsed: false, panel: null });
    useViewStore.setState({ screen: 'inbox', openId: null });
    usePreferencesStore.setState({ singleKeyShortcuts: true });
    installTauriMocks({ get_inbox: () => ({ threads: [], sync: idle, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }), check_now: () => undefined });
  });

  afterEach(() => {
    setAnnouncer(null);
  });

  function AppShellWithShortcuts() {
    useKeyboardShortcuts({ onShowShortcuts: () => undefined, onOpenSettings: () => undefined });
    return <AppShell />;
  }

  const tree = () => screen.queryByRole('tree', { name: 'Lists' });
  const sidebarWidth = () => Number(screen.getAllByRole('separator')[0].getAttribute('aria-valuenow'));

  it('should collapse and expand the sidebar with Mod+Shift+S and announce each', async () => {
    const user = userEvent.setup();
    const announcer = vi.fn();
    setAnnouncer(announcer);
    render(<AppShellWithShortcuts />);
    expect(tree()).toBeInTheDocument();

    await user.keyboard('{Control>}{Shift>}S{/Shift}{/Control}');
    expect(tree()).not.toBeInTheDocument();
    expect(announcer).toHaveBeenLastCalledWith('Sidebar collapsed');

    await user.keyboard('{Control>}{Shift>}S{/Shift}{/Control}');
    expect(tree()).toBeInTheDocument();
    expect(announcer).toHaveBeenLastCalledWith('Sidebar expanded');
  });

  it('should order the collapsed footer as new notifications, Refresh, GitHub status, and account', async () => {
    const user = userEvent.setup();
    function CollapsibleShell() {
      useKeyboardShortcuts({ onShowShortcuts: () => undefined, onOpenSettings: () => undefined });
      return <AppShell navFooter={<button type="button">octocat</button>} />;
    }
    // Left over from earlier tests, it would satisfy the wait before this inbox load, which clears held items.
    useSyncStore.setState({ syncStatus: null });
    render(<CollapsibleShell />);
    await vi.waitFor(() => expect(useSyncStore.getState().syncStatus).toEqual(idle));
    const heldThread = {
      id: 'held',
      repoFullName: 'acme/web',
      orgLogin: 'acme',
      orgAvatarUrl: '',
      repoName: 'web',
      isPrivate: false,
      subjectType: 'Issue',
      title: 'Held',
      number: 1,
      reason: 'mention',
      ownerType: 'organization',
      attention: [],
      isAuthor: false,
      advisoryId: null,
      deploymentRun: null,
      isFromViewerPr: false,
      ciOutcome: null,
      rowKey: 'held',
      notificationIds: ['held'],
      canUnsubscribe: true,
      failedWorkflows: [],
      workflowsNeedApproval: false,
      openedByBot: false,
      subjectState: null,
      isDraft: false,
      closeReason: null,
      unread: true,
      updatedAt: '2026-06-01T12:00:00Z',
      activityAt: '2026-06-01T12:00:00Z',
      updates: [],
      bookmarked: false,
      reminder: null,
      unsubscribed: false,
      isDone: false,
      newSince: null,
      branchDeletable: false,
      authorLogin: null,
      authorAvatarUrl: null,
      authorAssociation: null,
      checkStatus: null,
    } satisfies Thread;
    act(() => useInboxStore.setState({ incoming: [heldThread] }));

    await user.keyboard('{Control>}{Shift>}S{/Shift}{/Control}');

    const footer = screen.getByRole('region', { name: 'Account and updates' });
    const names = [/^Load 1 new notification\s*\(n\)$/i, 'Refresh', 'GitHub status', 'octocat'];
    expect(within(footer).getAllByRole('button')).toEqual(names.map((name) => within(footer).getByRole('button', { name })));

    // The new notifications button comes and goes on its own, so it must not add a second Tab stop, nor take the only one with it.
    // The end of the snap animation renders the whole footer, which would hide a missed update.
    await vi.waitFor(() => expect(useSidebarCollapseStore.getState().snapPhase).toBeNull());
    const tabStops = () =>
      within(footer)
        .getAllByRole('button')
        .filter((button) => button.tabIndex === 0);
    const loadButton = () => within(footer).queryByRole('button', { name: names[0] });
    act(() => loadButton()!.focus());
    act(() => useInboxStore.setState({ incoming: null }));
    expect(loadButton()).not.toBeInTheDocument();
    await vi.waitFor(() => expect(tabStops()).toHaveLength(1));
    act(() => within(footer).getByRole('button', { name: 'Refresh' }).focus());
    act(() => useInboxStore.setState({ incoming: [heldThread] }));
    expect(loadButton()).toBeInTheDocument();
    await vi.waitFor(() => expect(tabStops()).toEqual([within(footer).getByRole('button', { name: 'Refresh' })]));
  });

  it.each([
    { state: 'expanded', collapsed: false, next: '{ArrowRight}', order: ['octocat', 'GitHub status', 'Refresh'] },
    { state: 'collapsed', collapsed: true, next: '{ArrowDown}', order: ['Refresh', 'GitHub status', 'octocat'] },
  ])('should move through the $state footer with the arrow keys and leave it with Tab', async ({ collapsed, next, order }) => {
    const user = userEvent.setup();
    render(<AppShell navFooter={<button type="button">octocat</button>} />);
    if (collapsed) {
      act(() => useSidebarCollapseStore.getState().toggle());
    }
    const footer = screen.getByRole('toolbar', { name: 'Sidebar actions' });
    act(() => within(footer).getByRole('button', { name: order[0] }).focus());

    for (const name of order.slice(1)) {
      await user.keyboard(next);
      expect(within(footer).getByRole('button', { name })).toHaveFocus();
    }
    await user.keyboard('{Home}');
    expect(within(footer).getByRole('button', { name: order[0] })).toHaveFocus();
    await user.tab();
    for (const button of within(footer).getAllByRole('button')) {
      expect(button).not.toHaveFocus();
    }
  });

  it('should collapse and expand the sidebar with the arrow keys on its divider', async () => {
    const user = userEvent.setup();
    // Starts at its narrowest open width, where the next step left collapses it: 216px of the 2,000px that two panels report.
    localStorage.setItem('react-resizable-panels:main-panels', JSON.stringify({ nav: 10.8, content: 89.2 }));
    render(<AppShell />);
    expect(tree()).toBeInTheDocument();
    act(() => screen.getAllByRole('separator')[0].focus());

    await user.keyboard('{ArrowLeft}');
    expect(tree()).not.toBeInTheDocument();

    await user.keyboard('{ArrowRight}');
    expect(tree()).toBeInTheDocument();
  });

  it('should expand to the last open width after a restart', async () => {
    localStorage.setItem('react-resizable-panels:main-panels', JSON.stringify({ nav: 30, content: 70 }));
    const { unmount } = render(<AppShell />);
    expect(sidebarWidth()).toBe(30);
    act(() => useSidebarCollapseStore.getState().toggle());
    expect(tree()).not.toBeInTheDocument();
    // The layout is saved when a change is committed, which has happened by now.
    unmount();
    useSidebarCollapseStore.setState({ collapsed: false, panel: null });

    render(<AppShell />);
    expect(tree()).not.toBeInTheDocument();
    act(() => useSidebarCollapseStore.getState().toggle());

    expect(sidebarWidth()).toBe(30);
  });
});
