import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatTime } from './format-time';
import type { SyncStatus } from '../../ipc/bindings/SyncStatus';
import { useInboxStore } from '../../store/inbox-store';
import { useSyncStore } from '../../store/sync-store';
import { useViewStore } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { makeThread } from '../conversation/conversation-fixtures';
import { SyncControl } from './sync-control';
import { setReportedOnline } from '../../test/reported-connection';

const idle: SyncStatus = { state: 'idle', lastUpdatedAt: '2026-06-01T12:00:00Z', firstSyncLeft: null };

function renderControl(syncStatus: SyncStatus | null) {
  useSyncStore.setState({ syncStatus });
  return render(<SyncControl refreshRef={createRef()} />);
}

describe('SyncControl', () => {
  it('should show a spinner announced as Updating inside the refresh button while a check runs', () => {
    renderControl({ ...idle, state: 'syncing' });

    expect(within(screen.getByRole('button', { name: 'Refresh' })).getByText('Updating')).toBeInTheDocument();
  });

  it('should show held changes and refresh the inbox when the refresh button is chosen', async () => {
    const user = userEvent.setup();
    const refresh = vi.fn();
    installTauriMocks({ refresh_inbox: refresh });
    const incoming = [makeThread({ id: 'a' })];
    useInboxStore.setState({ threads: [], incoming });
    renderControl(idle);

    await user.click(screen.getByRole('button', { name: 'Refresh' }));

    expect(refresh).toHaveBeenCalledOnce();
    expect(useInboxStore.getState().threads).toEqual(incoming);
    expect(useInboxStore.getState().incoming).toBeNull();
  });

  it('should make refresh unavailable with a Checking for new notifications tooltip and start no second check while a check runs', async () => {
    const user = userEvent.setup();
    const refresh = vi.fn();
    installTauriMocks({ refresh_inbox: refresh });
    renderControl({ ...idle, state: 'syncing' });
    const button = screen.getByRole('button', { name: 'Refresh' });

    await user.click(button);
    button.focus();
    await user.keyboard('{Enter} ');

    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    expect(button).toHaveAccessibleDescription('Checking for new notifications');
    expect(refresh).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'offline', status: { ...idle, state: 'offline' as const }, reason: 'Unavailable offline' },
    { name: 'rate limited', status: { ...idle, state: 'rateLimited' as const, resumeAt: '2026-06-01T15:30:00Z' }, reason: `Unavailable until ${formatTime('2026-06-01T15:30:00Z')}` },
  ])('should make refresh unavailable with the reason when $name', async ({ status, reason }) => {
    setReportedOnline(false);
    const user = userEvent.setup();
    const refresh = vi.fn();
    installTauriMocks({ refresh_inbox: refresh });
    renderControl(status);
    const button = screen.getByRole('button', { name: 'Refresh' });

    await user.click(button);

    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    expect(button).toHaveAccessibleDescription(reason);
    expect(refresh).not.toHaveBeenCalled();
  });

  describe('on the news screen', () => {
    afterEach(() => {
      useViewStore.setState(useViewStore.getInitialState());
    });

    it('should check the news, not the inbox, even while the inbox syncs', async () => {
      const user = userEvent.setup();
      const refreshNews = vi.fn();
      const refreshInbox = vi.fn();
      installTauriMocks({ refresh_news: refreshNews, refresh_inbox: refreshInbox });
      useViewStore.setState({ screen: 'news' });
      renderControl({ ...idle, state: 'syncing' });

      await user.click(screen.getByRole('button', { name: 'Refresh' }));

      expect(refreshNews).toHaveBeenCalledOnce();
      expect(refreshInbox).not.toHaveBeenCalled();
    });

    it('should make refresh unavailable when offline', async () => {
      setReportedOnline(false);
      const user = userEvent.setup();
      const refreshNews = vi.fn();
      installTauriMocks({ refresh_news: refreshNews });
      useViewStore.setState({ screen: 'news' });
      renderControl({ ...idle, state: 'offline' });
      const button = screen.getByRole('button', { name: 'Refresh' });

      await user.click(button);

      expect(button).toHaveAccessibleDescription('Unavailable offline');
      expect(refreshNews).not.toHaveBeenCalled();
    });
  });
});
