import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './app';
import { makeConversation, makeThread } from './components/conversation/conversation-fixtures';
import type { AlertRule } from './ipc/bindings/AlertRule';
import type { Conversation } from './ipc/bindings/Conversation';
import type { LaunchState } from './ipc/bindings/LaunchState';
import type { Session } from './ipc/bindings/Session';
import type { Thread } from './ipc/bindings/Thread';
import { useInboxStore } from './store/inbox-store';
import type { ColorMode } from './ipc/bindings/ColorMode';
import { usePreferencesStore } from './store/preferences-store';
import { useRestoreStore } from './store/restore-store';
import { saveView } from './store/saved-view';
import { useSessionStore } from './store/session-store';
import { useViewStore } from './store/view-store';
import { emitMockEvent, installTauriMocks } from './test/tauri-mocks';

const signedOut: Session = { status: 'signedOut', account: null, authMethod: null, tokenExpiresAt: null, mockMode: true };
const account = { id: 1, login: 'octocat', avatarUrl: 'https://example.test/a.png' };
const signedIn: Session = { ...signedOut, status: 'signedIn', account, authMethod: 'pat' };
const inbox = { threads: [], sync: { state: 'idle' as const, lastUpdatedAt: null, firstSyncLeft: null }, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } };
const ready = (): LaunchState => 'ready';
const alertRules: AlertRule[] = [
  { scope: 'group', key: 'need-attention', enabled: true },
  { scope: 'group', key: 'your-prs', enabled: false },
  { scope: 'group', key: 'your-issues', enabled: false },
  { scope: 'group', key: 'bookmarked', enabled: false },
  { scope: 'group', key: 'repositories', enabled: false },
  { scope: 'category', key: 'mention', enabled: true },
];

describe('App', () => {
  beforeEach(() => {
    useSessionStore.setState({ session: null });
    useInboxStore.setState({ loaded: false, snapshot: null, threads: [] });
    useRestoreStore.setState(useRestoreStore.getInitialState(), true);
    usePreferencesStore.setState({ singleKeyShortcuts: false, colorMode: 'auto', sidebarRows: {} });
    useViewStore.setState({ screen: 'inbox', settingsSection: 'general', openId: null });
  });

  it('should show only the out-of-date screen and never read the session when the data file is newer', async () => {
    const getSession = vi.fn(() => signedOut);
    installTauriMocks({ get_launch_state: () => 'outOfDate', get_session: getSession });

    render(<App />);

    expect(await screen.findByRole('button', { name: 'Update GitThreads' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign in with GitHub' })).not.toBeInTheDocument();
    expect(getSession).not.toHaveBeenCalled();
  });

  it('should report the window as visible on the sign-in screen, so a check held while it was hidden can run', async () => {
    const setHidden = vi.fn();
    installTauriMocks({ get_launch_state: ready, get_session: () => signedOut, set_window_hidden: setHidden });

    render(<App />);

    await waitFor(() => expect(setHidden).toHaveBeenCalledWith({ hidden: false }));
  });

  it('should report whether Your PRs is on when signed in, and again when it is turned off', async () => {
    const report = vi.fn();
    installTauriMocks({ get_launch_state: ready, get_session: () => signedIn, get_inbox: () => inbox, set_your_prs_shown: report });
    render(<App />);
    await waitFor(() => expect(report).toHaveBeenCalledWith({ shown: true }));

    act(() => usePreferencesStore.getState().setSidebarRows([{ id: 'group:your-prs', on: false }]));

    await waitFor(() => expect(report).toHaveBeenLastCalledWith({ shown: false }));
  });

  it('should show the GitHub sign-in when signed out', async () => {
    installTauriMocks({ get_launch_state: ready, get_session: () => signedOut });

    render(<App />);

    expect(await screen.findByRole('button', { name: 'Sign in with GitHub' })).toBeInTheDocument();
  });

  it('should report the first screen once the sign-in screen shows', async () => {
    const firstScreenRendered = vi.fn();
    installTauriMocks({ get_launch_state: ready, get_session: () => signedOut, first_screen_rendered: firstScreenRendered });

    render(<App />);

    await screen.findByRole('button', { name: 'Sign in with GitHub' });
    await waitFor(() => expect(firstScreenRendered).toHaveBeenCalled());
  });

  it('should report the first screen only after the inbox has loaded when signed in', async () => {
    let finishInbox!: (value: typeof inbox) => void;
    const firstScreenRendered = vi.fn();
    installTauriMocks({
      get_launch_state: ready,
      get_session: () => signedIn,
      get_inbox: () => new Promise((resolve) => (finishInbox = resolve)),
      first_screen_rendered: firstScreenRendered,
    });

    render(<App />);

    await screen.findByRole('navigation', { name: 'Inbox navigation' });
    expect(firstScreenRendered).not.toHaveBeenCalled();
    finishInbox(inbox);
    await waitFor(() => expect(firstScreenRendered).toHaveBeenCalled());
  });

  /** A page that replaces one with a thread open. The inbox and the saved copy answer when the test says so. */
  function openRestoredPage(copy: Conversation | null, threads: Thread[]) {
    useViewStore.setState({ openId: makeThread().rowKey });
    const view = saveView();
    useViewStore.setState({ openId: null });
    const held = { finishInbox: () => {}, finishCopy: undefined as (() => void) | undefined, firstScreenRendered: vi.fn() };
    installTauriMocks({
      get_launch_state: ready,
      get_session: () => signedIn,
      get_saved_view: () => view,
      get_inbox: () => new Promise((resolve) => (held.finishInbox = () => resolve({ ...inbox, threads }))),
      get_cached_conversation: () => new Promise((resolve) => (held.finishCopy = () => resolve(copy))),
      fetch_conversation: () => new Promise(() => undefined),
      first_screen_rendered: held.firstScreenRendered,
    });
    render(<App />);
    return held;
  }

  it.each([
    { saved: 'is shown', copy: makeConversation() },
    { saved: 'is absent', copy: null },
  ])('should report a restored page only once its open thread settles, when the saved copy $saved', async ({ copy }) => {
    const restored = openRestoredPage(copy, [makeThread()]);
    await screen.findByRole('navigation', { name: 'Inbox navigation' });
    await act(async () => restored.finishInbox());
    await waitFor(() => expect(restored.finishCopy).toBeDefined());
    expect(restored.firstScreenRendered).not.toHaveBeenCalled();

    await act(async () => restored.finishCopy!());

    await waitFor(() => expect(restored.firstScreenRendered).toHaveBeenCalledOnce());
  });

  it('should report a restored page whose open thread is gone, with nothing open', async () => {
    const restored = openRestoredPage(null, []);
    await screen.findByRole('navigation', { name: 'Inbox navigation' });
    expect(restored.firstScreenRendered).not.toHaveBeenCalled();

    await act(async () => restored.finishInbox());

    await waitFor(() => expect(restored.firstScreenRendered).toHaveBeenCalledOnce());
    expect(useViewStore.getState().openId).toBeNull();
  });

  it('should show the GitHub sign-in when the session cannot be read at launch', async () => {
    installTauriMocks({
      get_launch_state: ready,
      get_session: () => {
        throw new Error('boom');
      },
    });

    render(<App />);

    expect(await screen.findByRole('button', { name: 'Sign in with GitHub' })).toBeInTheDocument();
  });

  it('should show the main view after a successful sign-in', async () => {
    const user = userEvent.setup();
    installTauriMocks({ get_launch_state: ready, get_session: () => signedOut, sign_in: () => signedIn, get_inbox: () => inbox });
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'Use a personal access token' }));
    await user.type(await screen.findByLabelText('Personal access token'), 'ghp_mock');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('navigation', { name: 'Inbox navigation' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Personal access token')).not.toBeInTheDocument();
  });

  it('should return to the GitHub sign-in with a banner when the token is revoked', async () => {
    installTauriMocks({ get_launch_state: ready, get_session: () => signedIn, get_inbox: () => inbox });
    render(<App />);
    await screen.findByRole('navigation', { name: 'Inbox navigation' });

    await emitMockEvent('session-changed', { ...signedOut, status: 'tokenInvalid' });

    expect(await screen.findByText(/Your sign-in stopped working/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in with GitHub' })).toBeInTheDocument();
  });

  it('should open the token form in Settings from the no-expiration banner and return focus on Back', async () => {
    const user = userEvent.setup();
    installTauriMocks({ get_launch_state: ready, get_session: () => signedIn, get_inbox: () => inbox });
    render(<App />);

    const trigger = (await screen.findAllByRole('button', { name: 'Replace token' }))[0];
    await user.click(trigger);

    expect(await screen.findByRole('treeitem', { name: 'Replace token' })).toHaveFocus();
    expect(screen.getByRole('heading', { level: 2, name: 'Replace token' })).toBeInTheDocument();
    expect(screen.getByLabelText('Personal access token')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back to inbox' }));
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('should open the token form from an OAuth organization restriction and hide it on a later ordinary Settings visit', async () => {
    const user = userEvent.setup();
    const thread = makeThread();
    installTauriMocks({
      get_launch_state: ready,
      get_session: () => ({ ...signedIn, authMethod: 'oauth' }),
      get_inbox: () => ({ ...inbox, threads: [thread] }),
      get_cached_conversation: () => null,
      fetch_conversation: () => Promise.reject({ kind: 'restricted', org: 'acme' }),
    });
    render(<App />);
    await screen.findByRole('navigation', { name: 'Inbox navigation' });
    useViewStore.getState().setOpenId(thread.id);

    await user.click((await screen.findAllByRole('button', { name: 'Use a token' }))[0]);
    expect(await screen.findByRole('heading', { level: 2, name: 'Replace token' })).toBeInTheDocument();
    expect(await screen.findByLabelText('Personal access token')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Back to inbox' }));
    await user.click(await screen.findByRole('button', { name: 'octocat' }));
    await user.click(screen.getByRole('menuitem', { name: 'Settings' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Personal access token')).not.toBeInTheDocument();
  });

  it('should clear an unsubmitted token after leaving Settings', async () => {
    const user = userEvent.setup();
    installTauriMocks({ get_launch_state: ready, get_session: () => signedIn, get_inbox: () => inbox });
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'octocat' }));
    await user.click(screen.getByRole('menuitem', { name: 'Settings' }));
    await user.click(within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('treeitem', { name: 'Replace token' }));
    await user.type(await screen.findByLabelText('Personal access token'), 'ghp_mock');
    await user.click(screen.getByRole('button', { name: 'Back to inbox' }));
    await waitFor(() => expect(screen.queryByLabelText('Personal access token', { selector: 'input' })).not.toBeInTheDocument());
    await user.click(screen.getByRole('button', { name: 'octocat' }));
    await user.click(screen.getByRole('menuitem', { name: 'Settings' }));
    await user.click(within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('treeitem', { name: 'Replace token' }));

    expect(await screen.findByLabelText('Personal access token')).toHaveValue('');
  });

  it('should open the shortcuts dialog from the account menu and with ?', async () => {
    const user = userEvent.setup();
    installTauriMocks({ get_launch_state: ready, get_session: () => signedIn, get_inbox: () => inbox });
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'octocat' }));
    await user.click(screen.getByRole('menuitem', { name: 'Keyboard shortcuts' }));

    expect(await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    usePreferencesStore.setState({ singleKeyShortcuts: true });
    await user.keyboard('?');

    expect(await screen.findByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument();
  });

  it('should switch between the inbox and news from the account menu', async () => {
    const user = userEvent.setup();
    installTauriMocks({ get_launch_state: ready, get_session: () => signedIn, get_inbox: () => inbox, mark_news_seen: () => undefined });
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'octocat' }));
    await user.click(screen.getByRole('menuitem', { name: /GitHub news/ }));

    expect(screen.getByRole('navigation', { name: 'News navigation' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('treeitem', { name: /All posts/ })).toHaveFocus());

    await user.click(screen.getByRole('button', { name: 'octocat' }));
    await user.click(screen.getByRole('menuitem', { name: 'Inbox' }));

    expect(screen.getByRole('navigation', { name: 'Inbox navigation' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('treeitem', { name: 'Inbox' })).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'octocat' }));
    expect(screen.getByRole('menuitem', { name: /GitHub news/ })).toBeInTheDocument();
  });

  it.each<{ stored: ColorMode; initial: string; option: string; colorMode: string; darkTheme: string }>([
    { stored: 'auto', initial: 'auto', option: 'Dark', colorMode: 'dark', darkTheme: 'dark' },
    { stored: 'auto', initial: 'auto', option: 'Dark dimmed', colorMode: 'dark', darkTheme: 'dark_dimmed' },
    { stored: 'dark_dimmed', initial: 'dark', option: 'System', colorMode: 'auto', darkTheme: 'dark' },
  ])('should set the html color mode to $colorMode and the dark theme to $darkTheme when $option is chosen over $stored', async ({ stored, initial, option, colorMode, darkTheme }) => {
    const user = userEvent.setup();
    usePreferencesStore.setState({ colorMode: stored });
    installTauriMocks({ get_launch_state: ready, get_session: () => signedIn, get_inbox: () => inbox, get_alert_rules: () => alertRules });
    render(<App />);
    expect(document.documentElement.dataset.colorMode).toBe(initial);

    await user.click(await screen.findByRole('button', { name: 'octocat' }));
    await user.click(screen.getByRole('menuitem', { name: 'Settings' }));
    await user.click(await screen.findByRole('button', { name: /^Theme: / }));
    await user.click(await screen.findByRole('menuitemradio', { name: option }));

    expect(document.documentElement.dataset.colorMode).toBe(colorMode);
    expect(document.documentElement.dataset.darkTheme).toBe(darkTheme);
  });

  it('should open the Settings page from the account menu and return focus to the account menu trigger on Back to inbox', async () => {
    const user = userEvent.setup();
    installTauriMocks({ get_launch_state: ready, get_session: () => signedIn, get_inbox: () => inbox, get_alert_rules: () => alertRules });
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'octocat' }));
    await user.click(screen.getByRole('menuitem', { name: 'Settings' }));

    expect(await screen.findByRole('treeitem', { name: 'General' })).toHaveFocus();
    expect(screen.queryByRole('navigation', { name: 'Inbox navigation' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Back to inbox' }));

    await waitFor(() => expect(screen.queryByRole('heading', { level: 1, name: 'Settings', hidden: true })).not.toBeInTheDocument());
    expect(screen.getByRole('navigation', { name: 'Inbox navigation' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'octocat' })).toHaveFocus();
  });

  it('should return from Settings with the Back shortcut and restore focus even when shortcuts are off', async () => {
    const user = userEvent.setup();
    installTauriMocks({ get_launch_state: ready, get_session: () => signedIn, get_inbox: () => inbox, get_alert_rules: () => alertRules });
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'octocat' }));
    await user.click(screen.getByRole('menuitem', { name: 'Settings' }));
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    await user.click(within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('treeitem', { name: 'General' }));

    await user.keyboard('{Alt>}{ArrowLeft}{/Alt}');

    await waitFor(() => expect(screen.getByRole('button', { name: 'octocat' })).toHaveFocus());
    expect(screen.getByRole('navigation', { name: 'Inbox navigation' })).toBeInTheDocument();
  });

  it('should return from GitHub status with the Back shortcut', async () => {
    const user = userEvent.setup();
    installTauriMocks({ get_launch_state: ready, get_session: () => signedIn, get_inbox: () => inbox, refresh_github_status: () => undefined });
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'GitHub status' }));
    await screen.findByRole('heading', { level: 1, name: 'GitHub status' });

    await user.keyboard('{Alt>}{ArrowLeft}{/Alt}');

    expect(await screen.findByRole('navigation', { name: 'Inbox navigation' })).toBeInTheDocument();
  });

  it('should leave Settings for GitHub news with g b and focus the news sidebar, not the account menu trigger', async () => {
    const user = userEvent.setup();
    usePreferencesStore.setState({ singleKeyShortcuts: true });
    installTauriMocks({ get_launch_state: ready, get_session: () => signedIn, get_inbox: () => inbox, get_alert_rules: () => alertRules, mark_news_seen: () => undefined });
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'octocat' }));
    await user.click(screen.getByRole('menuitem', { name: /^Settings/ }));
    expect(await screen.findByRole('treeitem', { name: 'General' })).toHaveFocus();
    const triggerFocused = vi.fn();
    screen.getByRole('button', { name: 'octocat', hidden: true }).addEventListener('focus', triggerFocused);
    await user.keyboard('gb');

    await waitFor(() => expect(screen.getByRole('treeitem', { name: /All posts/ })).toHaveFocus());
    expect(triggerFocused).not.toHaveBeenCalled();
  });

  it('should open Settings from the shortcuts banner and return focus to the account menu trigger on close', async () => {
    const user = userEvent.setup();
    installTauriMocks({ get_launch_state: ready, get_session: () => signedIn, get_inbox: () => inbox, get_alert_rules: () => alertRules });
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'octocat' }));
    await user.click(screen.getByRole('menuitem', { name: 'Keyboard shortcuts' }));
    await user.click((await screen.findAllByRole('button', { name: 'Go to Settings' }))[0]);

    expect(await screen.findByRole('heading', { level: 2, name: 'Keyboard shortcuts' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Back to inbox' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'octocat' })).toHaveFocus());
  });

  it('should open General after leaving Desktop alerts and reopening Settings from the account menu', async () => {
    const user = userEvent.setup();
    installTauriMocks({ get_launch_state: ready, get_session: () => signedIn, get_inbox: () => inbox, get_alert_rules: () => alertRules });
    render(<App />);

    await user.click(await screen.findByRole('button', { name: 'octocat' }));
    await user.click(screen.getByRole('menuitem', { name: 'Settings' }));
    const desktopAlerts = await screen.findByRole('treeitem', { name: 'Desktop alerts' });
    await user.click(desktopAlerts);
    await user.click(within(desktopAlerts).getByRole('treeitem', { name: 'Priority' }));
    expect(await screen.findByRole('heading', { level: 2, name: 'Desktop alerts: Priority' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Back to inbox' }));
    await user.click(await screen.findByRole('button', { name: 'octocat' }));
    await user.click(screen.getByRole('menuitem', { name: 'Settings' }));

    expect(await screen.findByRole('heading', { level: 2, name: 'General' })).toBeInTheDocument();
    expect(screen.getByRole('treeitem', { name: 'General' })).toHaveAttribute('aria-current', 'true');
  });

  describe('the command palette', () => {
    const thread = makeThread({ title: 'Flaky test', unread: false });

    /** The signed-in app with focus in the search field, so a wrong focus restore has somewhere to go. */
    async function renderFromSearchField() {
      const user = userEvent.setup();
      usePreferencesStore.setState({ singleKeyShortcuts: true });
      installTauriMocks({
        get_launch_state: ready,
        get_session: () => signedIn,
        get_inbox: () => ({ ...inbox, threads: [thread] }),
        search_threads: () => ({ threads: [thread], github: { url: 'https://github.com/search?q=flaky', item: null }, suggestions: [] }),
        fetch_conversation: () => makeConversation(),
      });
      // Strict mode, as the development build runs, mounts the dialog's focus handling twice.
      render(<App />, { reactStrictMode: true });
      const search = await screen.findByRole('textbox', { name: /Search/ });
      act(() => search.focus());
      await user.keyboard('{Control>}k{/Control}');
      expect(await screen.findByRole('combobox')).toHaveFocus();
      return { user, search };
    }

    it('should end in the conversation after Enter on a match', async () => {
      const { user } = await renderFromSearchField();

      await user.keyboard('flaky{Enter}');

      // eslint-disable-next-line testing-library/no-node-access -- which element inside the pane has focus is what's asked.
      await waitFor(() => expect(screen.getByRole('region', { name: 'Conversation' })).toContainElement(document.activeElement as HTMLElement));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });

    it.each(['{Escape}', '{Control>}k{/Control}'])('should close on %s and return focus to where it was', async (keys) => {
      const { user, search } = await renderFromSearchField();

      await user.keyboard(keys);

      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(search).toHaveFocus();
    });
  });
});
