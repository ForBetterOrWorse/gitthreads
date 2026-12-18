import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { usePreferencesStore } from '../../store/preferences-store';
import { useSessionStore } from '../../store/session-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { EraseDataDialog } from './erase-data-dialog';

const returnFocusRef = { current: null };

describe('EraseDataDialog', () => {
  beforeEach(() => {
    usePreferencesStore.setState({ singleKeyShortcuts: true, colorMode: 'dark' });
    useSessionStore.setState({ session: { status: 'signedIn', account: { id: 1, login: 'octocat', avatarUrl: '' }, authMethod: 'pat', tokenExpiresAt: null, mockMode: true } });
  });

  it('should name the account in the title and focus Cancel', () => {
    render(<EraseDataDialog returnFocusRef={returnFocusRef} onClose={vi.fn()} />);

    expect(screen.getByRole('alertdialog', { name: "Erase octocat's data?" })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
  });

  it('should close and erase nothing on Cancel', async () => {
    const user = userEvent.setup();
    const erase = vi.fn();
    const onClose = vi.fn();
    installTauriMocks({ erase_account_data: erase });
    render(<EraseDataDialog returnFocusRef={returnFocusRef} onClose={onClose} />);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(erase).not.toHaveBeenCalled();
    expect(usePreferencesStore.getState().colorMode).toBe('dark');
  });

  it('should ignore a second confirm while the first is pending', async () => {
    const user = userEvent.setup();
    const erase = vi.fn(() => new Promise<void>(() => {}));
    installTauriMocks({ erase_account_data: erase });
    render(<EraseDataDialog returnFocusRef={returnFocusRef} onClose={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: 'Erase account data' }));
    await user.click(screen.getByRole('button', { name: 'Erase account data' }));

    expect(erase).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['credentialAccess', "Couldn't erase this account's data. Nothing was erased. Allow access when your computer asks, so GitThreads can remove your saved sign-in."],
    ['other', "Couldn't erase this account's data."],
  ] as const)('should keep the dialog open with the %s failure and retry on confirm', async (kind, text) => {
    const user = userEvent.setup();
    const erase = vi.fn(() => {
      throw { kind };
    });
    installTauriMocks({ erase_account_data: erase });
    render(<EraseDataDialog returnFocusRef={returnFocusRef} onClose={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: 'Erase account data' }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(usePreferencesStore.getState().colorMode).toBe('dark');

    await user.click(screen.getByRole('button', { name: 'Erase account data' }));

    await waitFor(() => expect(erase).toHaveBeenCalledTimes(2));
    expect(useSessionStore.getState().signOutError).toBeNull();
  });
});
