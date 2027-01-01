import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { useSessionStore } from '../../store/session-store';
import { useViewStore } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { SettingsPage } from './settings-page';

/** A page inside a group. Sidebar and Desktop alerts list pages with the same names, so the group picks one. */
function pageIn(group: 'Sidebar' | 'Desktop alerts', name: string) {
  return within(screen.getByRole('treeitem', { name: group })).getByRole('treeitem', { name });
}

function closeSettings() {
  useViewStore.getState().closeSettings();
}

describe('SettingsPage', () => {
  beforeEach(() => {
    useViewStore.setState({ screen: 'settings', settingsSection: 'general' });
    useSessionStore.setState({ session: { status: 'signedIn', account: { id: 1, login: 'octocat', avatarUrl: '' }, authMethod: 'pat', tokenExpiresAt: null, mockMode: true } });
    installTauriMocks({ get_alert_rules: () => [{ scope: 'group', key: 'need-attention', enabled: true }] });
  });

  it('should start with focus on the current page in the sidebar', () => {
    useViewStore.setState({ settingsSection: 'permissions' });
    render(<SettingsPage onBack={closeSettings} />);

    expect(screen.getByRole('treeitem', { name: 'Permissions' })).toHaveFocus();
  });

  it.each([
    ['inbox', 'Back to inbox'],
    ['news', 'Back to GitHub news'],
  ] as const)('should return to %s after changing settings sections', async (origin, backLabel) => {
    const user = userEvent.setup();
    useViewStore.setState({ screen: origin });
    useViewStore.getState().openSettings();
    render(<SettingsPage onBack={closeSettings} />);

    await user.click(within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('treeitem', { name: 'Data' }));
    await user.click(screen.getByRole('button', { name: backLabel }));

    expect(useViewStore.getState().screen).toBe(origin);
  });

  it.each([
    ['pat', true],
    ['oauth', false],
    [null, true],
  ] as const)('should show the token section for authMethod %s: %s', (authMethod, visible) => {
    useSessionStore.setState((state) => ({ session: { ...state.session!, authMethod } }));
    render(<SettingsPage onBack={closeSettings} />);

    const sidebar = screen.getByRole('navigation', { name: 'Settings sections' });
    expect(within(sidebar).queryByRole('treeitem', { name: 'Replace token' }) !== null).toBe(visible);
  });

  it('should show the token section for an OAuth restriction recovery action', () => {
    useSessionStore.setState((state) => ({ session: { ...state.session!, authMethod: 'oauth' } }));
    useViewStore.setState({ settingsSection: 'replace-token' });
    render(<SettingsPage onBack={closeSettings} showTokenForOAuth />);

    expect(screen.getByRole('heading', { level: 2, name: 'Replace token' })).toBeInTheDocument();
    expect(screen.getByLabelText('Personal access token')).toBeInTheDocument();
  });

  it('should open the token form in its own settings section', async () => {
    const user = userEvent.setup();
    render(<SettingsPage onBack={closeSettings} />);

    await user.click(within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('treeitem', { name: 'Replace token' }));

    expect(await screen.findByRole('heading', { level: 2, name: 'Replace token' })).toBeInTheDocument();
    expect(screen.getByLabelText('Personal access token')).toBeInTheDocument();
    expect(within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('treeitem', { name: 'Replace token' })).toHaveAttribute('aria-current', 'true');
  });

  it('should list General and Desktop alerts in the sidebar and mark the current one', () => {
    render(<SettingsPage onBack={closeSettings} />);

    expect(screen.getByRole('treeitem', { name: 'General' })).toHaveAttribute('aria-current', 'true');
    expect(screen.getByRole('treeitem', { name: 'Desktop alerts' })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('button', { name: /^Theme: / })).toBeInTheDocument();
  });

  it('should show the Desktop alerts list open when one of its pages is current', () => {
    useViewStore.setState({ settingsSection: 'alerts-repositories' });
    render(<SettingsPage onBack={closeSettings} />);

    expect(screen.getByRole('treeitem', { name: 'Desktop alerts' })).toHaveAttribute('aria-expanded', 'true');
    expect(pageIn('Desktop alerts', 'Repositories')).toHaveAttribute('aria-current', 'true');
  });

  it('should show only the chosen Desktop alerts page', async () => {
    const user = userEvent.setup();
    render(<SettingsPage onBack={closeSettings} />);

    const desktopAlerts = screen.getByRole('treeitem', { name: 'Desktop alerts' });
    expect(desktopAlerts).toHaveAttribute('aria-expanded', 'false');
    await user.click(desktopAlerts);
    expect(desktopAlerts).toHaveAttribute('aria-expanded', 'true');
    await user.click(pageIn('Desktop alerts', 'Priority'));

    expect(useViewStore.getState().settingsSection).toBe('alerts-priority');
    expect(await screen.findByRole('heading', { level: 2, name: 'Desktop alerts: Priority' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Need attention' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Theme: /, hidden: true })).not.toBeInTheDocument());
  });

  it('should mark only the opened page when both groups list one with its name', async () => {
    const user = userEvent.setup();
    render(<SettingsPage onBack={closeSettings} />);
    await user.click(screen.getByRole('treeitem', { name: 'Sidebar' }));
    await user.click(screen.getByRole('treeitem', { name: 'Desktop alerts' }));

    await user.click(pageIn('Sidebar', 'Priority'));

    expect(await screen.findByRole('heading', { level: 2, name: 'Sidebar: Priority' })).toBeInTheDocument();
    expect(pageIn('Sidebar', 'Priority')).toHaveAttribute('aria-current', 'true');
    expect(pageIn('Desktop alerts', 'Priority')).not.toHaveAttribute('aria-current');
  });

  it('should open the Auto-done page from the sidebar', async () => {
    const user = userEvent.setup();
    installTauriMocks({ get_auto_done_rules: () => [], get_auto_done_choices: () => ({ labels: [], repositories: [], owners: [], authors: [] }) });
    render(<SettingsPage onBack={closeSettings} />);

    await user.click(within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('treeitem', { name: 'Auto-done' }));

    expect(await screen.findByRole('heading', { level: 2, name: 'Auto-done' })).toBeInTheDocument();
    expect(screen.getByText(/Choose which issues and pull requests to mark as done/)).toBeInTheDocument();
  });

  it('should open the Permissions section from its navigation item', async () => {
    const user = userEvent.setup();
    installTauriMocks({ get_read_project_changes: () => ({ enabled: false, turnedOffByApp: false, scopeStatus: 'unknown' }) });
    render(<SettingsPage onBack={closeSettings} />);

    await user.click(within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('treeitem', { name: 'Permissions' }));

    expect(await screen.findByRole('heading', { level: 2, name: 'Permissions' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Read project changes' })).toBeInTheDocument();
  });
});
