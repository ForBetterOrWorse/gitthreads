import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { platform } from '@tauri-apps/plugin-os';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useChangelogStore } from '../../store/changelog-store';
import { useViewStore } from '../../store/view-store';
import { useAppUpdateStore } from '../../store/app-update-store';
import { usePreferencesStore } from '../../store/preferences-store';
import { useSessionStore } from '../../store/session-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { LiveRegion } from '../live-region/live-region';
import { AccountMenu } from './account-menu';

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
  await user.click(screen.getByRole('button', { name: 'octocat' }));
}

describe('AccountMenu', () => {
  beforeEach(() => {
    usePreferencesStore.setState({ singleKeyShortcuts: false });
    useAppUpdateStore.setState({ appUpdate: null });
    useSessionStore.setState({ session: { status: 'signedIn', account, authMethod: 'pat', tokenExpiresAt: null, mockMode: true } });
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

  it('should name the menu button and the Settings item with New version ready only while a version is ready', async () => {
    const user = userEvent.setup();
    useAppUpdateStore.setState({ appUpdate: { currentVersion: '0.1.0', ready: { version: '0.1.1', installsOnQuit: true } } });
    renderMenu();
    expect(screen.getByRole('button', { name: 'octocat New version ready' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /octocat/ }));
    expect(screen.getByRole('menuitem', { name: 'Settings New version ready' })).toBeInTheDocument();

    await user.keyboard('{Escape}');
    act(() => useAppUpdateStore.setState({ appUpdate: { currentVersion: '0.1.0', ready: null } }));
    await user.click(screen.getByRole('button', { name: /octocat/ }));

    expect(screen.getByRole('button', { name: 'octocat' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Settings' })).toBeInTheDocument();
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

    await openMenu(user);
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

  it('should tag the GitHub changelog item with Updated until the changelog is opened', async () => {
    const user = userEvent.setup();
    installTauriMocks({ mark_changelog_seen: () => {} });
    useChangelogStore.setState({ hasUnseen: true });
    useViewStore.setState({ screen: 'inbox' });
    usePreferencesStore.setState({ singleKeyShortcuts: true });
    renderMenu();

    await openMenu(user);
    const changelogItem = screen.getByRole('menuitem', { name: /GitHub changelog.*available/i });
    expect(within(changelogItem).getByText('New posts are available')).toBeInTheDocument();
    expect(within(changelogItem).getByText('g')).toBeInTheDocument();
    expect(within(changelogItem).getByText('n')).toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: /GitHub changelog/ }));

    expect(useViewStore.getState().screen).toBe('changelog');
    await openMenu(user);
    const inboxItem = screen.getByRole('menuitem', { name: /^Inbox/ });
    expect(within(inboxItem).getByText('g')).toBeInTheDocument();
    expect(within(inboxItem).getByText('i')).toBeInTheDocument();
    await user.click(inboxItem);
    await openMenu(user);
    expect(within(screen.getByRole('menuitem', { name: /GitHub changelog/i })).queryByText('New posts are available')).not.toBeInTheDocument();
  });

  it('should leave Quit GitThreads out of the menu on macOS', async () => {
    const user = userEvent.setup();
    vi.mocked(platform).mockReturnValue('macos');
    renderMenu();

    await openMenu(user);

    expect(screen.getByRole('menuitem', { name: 'Sign out' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', { name: 'Quit GitThreads' })).not.toBeInTheDocument();
  });

  it.each([
    ['on', true, true],
    ['off', false, false],
  ])('should show the Shift+/ key hint on Keyboard shortcuts only when shortcuts are %s', async (_name, singleKeyShortcuts, shown) => {
    const user = userEvent.setup();
    usePreferencesStore.setState({ singleKeyShortcuts });
    renderMenu({ onShowShortcuts: vi.fn() });

    await openMenu(user);

    const menuItem = within(screen.getByRole('menuitem', { name: /Keyboard shortcuts/ }));
    expect(menuItem.queryByText('⇧') !== null && menuItem.queryByText('/') !== null).toBe(shown);
  });
});
