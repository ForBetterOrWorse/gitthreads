import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { platform } from '@tauri-apps/plugin-os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useNewsStore } from '../../store/news-store';
import { useViewStore } from '../../store/view-store';
import { useAppUpdateStore } from '../../store/app-update-store';
import { usePreferencesStore } from '../../store/preferences-store';
import { useSessionStore } from '../../store/session-store';
import { useSidebarCollapseStore } from '../../store/sidebar-collapse-store';
import { useInboxStore } from '../../store/inbox-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { UI_RULES_FIXTURE } from '../../test/ui-rules-fixture';
import { LiveRegion } from '../live-region/live-region';
import { AccountMenu } from './account-menu';

const DAY_MS = 24 * 60 * 60 * 1000;

/** A `waitingSince` that many days before now. */
function waitedFor(days: number): string {
  return new Date(Date.now() - days * DAY_MS).toISOString();
}

const account = { id: 1, login: 'octocat', avatarUrl: 'https://example.test/a.png' };

function renderMenu(props: Partial<Parameters<typeof AccountMenu>[0]> = {}) {
  return render(
    <>
      <LiveRegion />
      <AccountMenu account={account} onShowSettings={vi.fn()} {...props} />
    </>
  );
}

async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: /octocat/ }));
}

describe('AccountMenu', () => {
  beforeEach(() => {
    usePreferencesStore.setState({ singleKeyShortcuts: false });
    useAppUpdateStore.setState({ appUpdate: null, installing: false, installFailures: 0 });
    useInboxStore.setState({ threads: [], incoming: null, pending: new Map() });
    useSessionStore.setState({ session: { status: 'signedIn', account, authMethod: 'pat', tokenExpiresAt: null, mockMode: true } });
  });

  afterEach(() => {
    vi.useRealTimers();
    useSidebarCollapseStore.setState({ collapsed: false });
  });

  it.each([
    [1, 'New GitThreads version ready'],
    [8, 'GitThreads update recommended'],
    [15, 'GitThreads update strongly recommended'],
  ])('should name the update level on the menu button after waiting %s days', (days, label) => {
    useAppUpdateStore.setState({ appUpdate: { currentVersion: '0.1.0', ready: { version: '0.1.1', installsOnQuit: true, waitingSince: waitedFor(days) } } });
    renderMenu();

    expect(screen.getByRole('button', { name: `octocat ${label}` })).toBeInTheDocument();
  });

  it('should name the collapsed menu button by the login and the waiting update', () => {
    useSidebarCollapseStore.setState({ collapsed: true });
    useAppUpdateStore.setState({ appUpdate: { currentVersion: '0.1.0', ready: { version: '0.1.1', installsOnQuit: true, waitingSince: waitedFor(1) } } });
    renderMenu();

    expect(screen.getByRole('button', { name: 'octocat New GitThreads version ready' })).toBeInTheDocument();
  });

  it('should open the collapsed menu on Right', async () => {
    const user = userEvent.setup();
    useSidebarCollapseStore.setState({ collapsed: true });
    renderMenu();
    act(() => screen.getByRole('button', { name: 'octocat' }).focus());

    await user.keyboard('{ArrowRight}');

    expect(screen.getByRole('menuitem', { name: 'Settings' })).toBeInTheDocument();
  });

  it('should move the menu button to the next level when the wait crosses a threshold', () => {
    vi.useFakeTimers();
    useAppUpdateStore.setState({ appUpdate: { currentVersion: '0.1.0', ready: { version: '0.1.1', installsOnQuit: true, waitingSince: waitedFor(6.9) } } });
    renderMenu();
    expect(screen.getByRole('button', { name: 'octocat New GitThreads version ready' })).toBeInTheDocument();

    act(() => vi.advanceTimersByTime(0.2 * DAY_MS));
    expect(screen.getByRole('button', { name: 'octocat GitThreads update recommended' })).toBeInTheDocument();

    act(() => vi.advanceTimersByTime(7 * DAY_MS));
    expect(screen.getByRole('button', { name: 'octocat GitThreads update strongly recommended' })).toBeInTheDocument();
  });

  it('should reach the next level within an hour of waking when the computer slept past the threshold', () => {
    vi.useFakeTimers();
    useAppUpdateStore.setState({ appUpdate: { currentVersion: '0.1.0', ready: { version: '0.1.1', installsOnQuit: true, waitingSince: waitedFor(6) } } });
    renderMenu();

    // Sleep moves the wall clock without running timers.
    vi.setSystemTime(Date.now() + 2 * DAY_MS);
    act(() => vi.advanceTimersByTime(60 * 60 * 1000));

    expect(screen.getByRole('button', { name: 'octocat GitThreads update recommended' })).toBeInTheDocument();
  });

  it('should show the Keyboard shortcuts item only when a handler is given', async () => {
    const user = userEvent.setup();
    const onShowShortcuts = vi.fn();
    const { unmount } = renderMenu();
    await openMenu(user);
    expect(screen.queryByRole('menuitem', { name: 'Keyboard shortcuts' })).not.toBeInTheDocument();
    unmount();

    renderMenu({ onShowShortcuts });
    await openMenu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Keyboard shortcuts' }));

    expect(onShowShortcuts).toHaveBeenCalledWith(screen.getByRole('button', { name: /octocat/ }));
  });

  it('should show the update action at the bottom and mark only the menu button while a version is ready', async () => {
    const user = userEvent.setup();
    useAppUpdateStore.setState({ appUpdate: { currentVersion: '0.1.0', ready: { version: '0.1.1', installsOnQuit: true, waitingSince: waitedFor(1) } } });
    renderMenu();
    expect(screen.getByRole('button', { name: 'octocat New GitThreads version ready' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /octocat/ }));
    const updateItem = screen.getByRole('menuitem', { name: 'Restart to update GitThreads' });
    expect(screen.getAllByRole('menuitem').slice(-1)[0]).toBe(updateItem);
    expect(screen.getByRole('menuitem', { name: 'Settings' })).toBeInTheDocument();

    await user.keyboard('{Escape}');
    act(() => useAppUpdateStore.setState({ appUpdate: { currentVersion: '0.1.0', ready: null } }));
    await user.click(screen.getByRole('button', { name: /octocat/ }));

    expect(screen.getByRole('button', { name: 'octocat' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Settings' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Restart to update GitThreads' })).not.toBeInTheDocument();
  });

  it('should not start a second update while the first install is pending', async () => {
    const user = userEvent.setup();
    const restart = vi.fn(() => new Promise<void>(() => undefined));
    installTauriMocks({ restart_to_update: restart });
    useAppUpdateStore.setState({ appUpdate: { currentVersion: '0.1.0', ready: { version: '0.1.1', installsOnQuit: true, waitingSince: waitedFor(1) } } });
    renderMenu();

    await openMenu(user);
    const updateItem = screen.getByRole('menuitem', { name: 'Restart to update GitThreads' });
    await user.click(updateItem);
    await user.click(updateItem);

    expect(restart).toHaveBeenCalledTimes(1);
  });

  it.each([
    [true, false],
    [false, true],
  ])('should say a password is needed only when the install would ask for one: installsOnQuit %s', async (installsOnQuit, shown) => {
    const user = userEvent.setup();
    useAppUpdateStore.setState({ appUpdate: { currentVersion: '0.1.0', ready: { version: '0.1.1', installsOnQuit, waitingSince: waitedFor(1) } } });
    renderMenu();

    await openMenu(user);

    const updateItem = screen.getByRole('menuitem', { name: 'Restart to update GitThreads' });
    expect(within(updateItem).queryByText('Your computer will ask for a password to install the new version.') !== null).toBe(shown);
  });

  it('should close the menu and return focus to its button when the install fails', async () => {
    const user = userEvent.setup();
    installTauriMocks({
      restart_to_update: () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw { kind: 'installFailed' };
      },
    });
    useAppUpdateStore.setState({ appUpdate: { currentVersion: '0.1.0', ready: { version: '0.1.1', installsOnQuit: true, waitingSince: waitedFor(1) } } });
    renderMenu();

    await openMenu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Restart to update GitThreads' }));

    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: /octocat/ })).toHaveFocus();
  });

  it('should sign out in one select with no dialog', async () => {
    const user = userEvent.setup();
    const signOut = vi.fn();
    installTauriMocks({ sign_out: signOut, queued_action_count: () => 0 });
    renderMenu();

    await openMenu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));

    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('should open the sign-out dialog when changes are queued, and return focus to the trigger on Cancel', async () => {
    const user = userEvent.setup();
    const signOut = vi.fn();
    installTauriMocks({ queued_action_count: () => 2, send_queued_actions: () => new Promise(() => {}), sign_out: signOut });
    renderMenu();

    // WebKit doesn't focus a button on click, so opening the menu must not move focus here either.
    fireEvent.click(screen.getByRole('button', { name: /octocat/ }));
    await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    expect(await screen.findByRole('dialog', { name: 'Sign out' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(signOut).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'octocat' })).toHaveFocus();
  });

  it('should hold the sign-out failure in the session store when signing out fails', async () => {
    const user = userEvent.setup();
    installTauriMocks({
      queued_action_count: () => 0,
      sign_out: () => {
        throw { kind: 'credentialAccess' };
      },
    });
    renderMenu();

    await openMenu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Sign out' }));

    await waitFor(() => expect(useSessionStore.getState().signOutError).toEqual({ kind: 'credentialAccess' }));
  });

  it('should pass the trigger to onShowSettings when Settings is chosen', async () => {
    const user = userEvent.setup();
    const onShowSettings = vi.fn();
    renderMenu({ onShowSettings });

    await openMenu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Settings' }));

    expect(onShowSettings).toHaveBeenCalledWith(screen.getByRole('button', { name: 'octocat' }));
  });

  it('should tag the GitHub news item with Updated until the news is opened', async () => {
    const user = userEvent.setup();
    installTauriMocks({ mark_news_seen: () => {} });
    useNewsStore.setState({ hasUnseen: true });
    useViewStore.setState({ screen: 'inbox' });
    usePreferencesStore.setState({ singleKeyShortcuts: true });
    renderMenu();

    await openMenu(user);
    const newsItem = screen.getByRole('menuitem', { name: /GitHub news.*available/i });
    expect(within(newsItem).getByText('New posts are available')).toBeInTheDocument();
    expect(within(newsItem).getByText('g')).toBeInTheDocument();
    expect(within(newsItem).getByText('b')).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: /GitHub news/ }));

    expect(useViewStore.getState().screen).toBe('news');
    await openMenu(user);
    const inboxItem = screen.getByRole('menuitem', { name: /^Inbox/ });
    expect(within(inboxItem).getByText('g')).toBeInTheDocument();
    expect(within(inboxItem).getByText('n')).toBeInTheDocument();
    await user.click(inboxItem);
    await openMenu(user);
    expect(within(screen.getByRole('menuitem', { name: /GitHub news/i })).queryByText('New posts are available')).not.toBeInTheDocument();
  });

  it('should show unread Inbox notifications in the menu on the news screen', async () => {
    const user = userEvent.setup();
    const thread = { ...UI_RULES_FIXTURE.threads[0], unread: false, attention: [], isDone: false };
    useViewStore.setState({ screen: 'news' });
    useInboxStore.setState({ threads: [thread] });
    renderMenu();

    await openMenu(user);
    expect(screen.getByRole('menuitem', { name: 'Inbox' })).toBeInTheDocument();

    act(() => useInboxStore.setState({ threads: [{ ...thread, unread: true }] }));
    expect(screen.getByRole('menuitem', { name: 'Inbox Unread notifications' })).toBeInTheDocument();

    act(() => useInboxStore.setState({ pending: new Map([[thread.rowKey, { unread: false }]]) }));
    expect(screen.getByRole('menuitem', { name: 'Inbox' })).toBeInTheDocument();

    act(() =>
      useInboxStore.setState({
        pending: new Map(),
        threads: [{ ...thread, attention: [{ category: 'mention', events: [], latestEventAt: thread.updatedAt, unread: true, teams: [] }] }],
      })
    );
    expect(screen.getByRole('menuitem', { name: 'Inbox Unread notifications' })).toBeInTheDocument();

    act(() => useInboxStore.setState({ threads: [{ ...thread, unread: true, isDone: true }] }));
    expect(screen.getByRole('menuitem', { name: 'Inbox' })).toBeInTheDocument();
  });

  it('should show unread Inbox notifications in the menu while they are held', async () => {
    const user = userEvent.setup();
    const thread = { ...UI_RULES_FIXTURE.threads[0], unread: false, attention: [], isDone: false };
    useViewStore.setState({ screen: 'news' });
    useInboxStore.setState({ threads: [thread], incoming: [{ ...thread, unread: true }] });
    renderMenu();

    await openMenu(user);
    expect(screen.getByRole('menuitem', { name: 'Inbox Unread notifications' })).toBeInTheDocument();
  });

  it('should leave Quit GitThreads out of the menu on macOS', async () => {
    const user = userEvent.setup();
    vi.mocked(platform).mockReturnValue('macos');
    renderMenu();

    await openMenu(user);

    expect(screen.getByRole('menuitem', { name: 'Sign out' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Quit GitThreads' })).not.toBeInTheDocument();
  });
});
