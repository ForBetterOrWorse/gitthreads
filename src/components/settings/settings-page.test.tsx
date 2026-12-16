import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { useAppUpdateStore } from '../../store/app-update-store';
import { useSessionStore } from '../../store/session-store';
import { useViewStore } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { SettingsPage } from './settings-page';

/** The Sidebar and Desktop alerts items list pages with the same names, and Desktop alerts comes second. */
function alertPage(name: string) {
  return screen.getAllByRole('button', { name })[1];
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

  it('should show the update banner above the Settings title in every section while a version is ready', async () => {
    const user = userEvent.setup();
    useAppUpdateStore.setState({ appUpdate: { currentVersion: '0.1.0', ready: { version: '0.1.1', installsOnQuit: true } } });
    render(<SettingsPage onBack={closeSettings} />);
    expect(screen.getByText('GitThreads 0.1.1 is ready.')).toBeInTheDocument();

    await user.click(within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('button', { name: 'Data' }));

    await screen.findByRole('heading', { level: 2, name: 'Data' });
    expect(screen.getByText('GitThreads 0.1.1 is ready.')).toBeInTheDocument();
    const banner = screen.getByText('GitThreads 0.1.1 is ready.');
    expect(banner.compareDocumentPosition(screen.getByRole('heading', { level: 1, name: 'Settings' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('should show the Settings heading and focus it', () => {
    render(<SettingsPage onBack={closeSettings} />);

    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toHaveFocus();
  });

  it.each([
    ['inbox', 'Back to inbox'],
    ['news', 'Back to GitHub news'],
  ] as const)('should return to %s after changing settings sections', async (origin, backLabel) => {
    const user = userEvent.setup();
    useViewStore.setState({ screen: origin });
    useViewStore.getState().openSettings();
    render(<SettingsPage onBack={closeSettings} />);

    await user.click(within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('button', { name: 'Data' }));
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
    expect(within(sidebar).queryByRole('button', { name: 'Replace token' }) !== null).toBe(visible);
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

    await user.click(within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('button', { name: 'Replace token' }));

    expect(await screen.findByRole('heading', { level: 2, name: 'Replace token' })).toBeInTheDocument();
    expect(screen.getByLabelText('Personal access token')).toBeInTheDocument();
    expect(within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('button', { name: 'Replace token' })).toHaveAttribute('aria-current', 'page');
  });

  it('should list General and Desktop alerts in the sidebar and mark the current one', () => {
    render(<SettingsPage onBack={closeSettings} />);

    expect(screen.getByRole('button', { name: 'General' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: 'Desktop alerts' })).not.toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('combobox', { name: 'Theme' })).toBeInTheDocument();
  });

  it('should show the Desktop alerts list open when one of its pages is current', () => {
    useViewStore.setState({ settingsSection: 'alerts-people' });
    render(<SettingsPage onBack={closeSettings} />);

    expect(screen.getByRole('button', { name: 'Desktop alerts' })).toHaveAttribute('aria-expanded', 'true');
    expect(alertPage('People')).toHaveAttribute('aria-current', 'page');
  });

  it('should show only the chosen Desktop alerts page', async () => {
    const user = userEvent.setup();
    render(<SettingsPage onBack={closeSettings} />);

    const desktopAlerts = screen.getByRole('button', { name: 'Desktop alerts' });
    expect(desktopAlerts).toHaveAttribute('aria-expanded', 'false');
    await user.click(desktopAlerts);
    expect(desktopAlerts).toHaveAttribute('aria-expanded', 'true');
    await user.click(alertPage('Priority'));

    expect(useViewStore.getState().settingsSection).toBe('alerts-priority');
    expect(await screen.findByRole('heading', { level: 2, name: 'Desktop alerts: Priority' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Need attention' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(screen.queryByRole('combobox', { name: 'Theme', hidden: true })).not.toBeInTheDocument());
  });

  it('should show only the chosen Auto-done page, with Add custom rule on the bots page alone', async () => {
    const user = userEvent.setup();
    useViewStore.setState({ settingsSection: 'auto-done-people' });
    installTauriMocks({ get_auto_done_rules: () => [], get_auto_done_bots: () => [], known_bots: () => [] });
    render(<SettingsPage onBack={closeSettings} />);

    expect(await screen.findByRole('heading', { level: 2, name: 'Auto-done: By other people' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add custom rule' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'By bots' }));

    expect(await screen.findByRole('heading', { level: 2, name: 'Auto-done: By bots' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Add custom rule' })).toBeInTheDocument();
  });
});
