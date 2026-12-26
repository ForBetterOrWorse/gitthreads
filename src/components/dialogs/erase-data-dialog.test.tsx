import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { usePreferencesStore } from '../../store/preferences-store';
import { useSessionStore } from '../../store/session-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { EraseDataDialog } from './erase-data-dialog';

const returnFocusRef = { current: null };

function usernameField() {
  return screen.getByRole('textbox', { name: 'To confirm, type "octocat"' });
}

describe('EraseDataDialog', () => {
  beforeEach(() => {
    usePreferencesStore.setState({ singleKeyShortcuts: true, colorMode: 'dark' });
    useSessionStore.setState({ session: { status: 'signedIn', account: { id: 1, login: 'octocat', avatarUrl: '' }, authMethod: 'pat', tokenExpiresAt: null, mockMode: true } });
  });

  it('should name the account in the title and focus the username field', () => {
    render(<EraseDataDialog returnFocusRef={returnFocusRef} onClose={vi.fn()} />);

    expect(screen.getByRole('alertdialog', { name: "Erase octocat's data?" })).toBeInTheDocument();
    expect(usernameField()).toHaveFocus();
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

  it.each([
    ['nothing', '{Enter}', 'Enter your username.'],
    ['part of the username', 'octo{Enter}', "The username doesn't match."],
  ])('should erase nothing and explain why with %s typed, until the user types again', async (_name, typed, problem) => {
    const user = userEvent.setup();
    const erase = vi.fn();
    installTauriMocks({ erase_account_data: erase });
    render(<EraseDataDialog returnFocusRef={returnFocusRef} onClose={vi.fn()} />);

    // Return in the field and a press on the button must both obey the check.
    await user.type(usernameField(), typed);
    await user.click(screen.getByRole('button', { name: 'Erase account data' }));

    expect(erase).not.toHaveBeenCalled();
    expect(usernameField()).toHaveFocus();
    expect(usernameField()).toHaveAccessibleDescription(problem);

    await user.type(usernameField(), 'c');
    expect(screen.queryByText(problem)).not.toBeInTheDocument();
  });

  it('should accept the username in another case', async () => {
    const user = userEvent.setup();
    const erase = vi.fn(() => new Promise<void>(() => {}));
    installTauriMocks({ erase_account_data: erase });
    render(<EraseDataDialog returnFocusRef={returnFocusRef} onClose={vi.fn()} />);

    await user.type(usernameField(), 'OctoCat{Enter}');

    expect(erase).toHaveBeenCalledTimes(1);
  });

  it('should ignore a second confirm while the first is pending', async () => {
    const user = userEvent.setup();
    const erase = vi.fn(() => new Promise<void>(() => {}));
    installTauriMocks({ erase_account_data: erase });
    render(<EraseDataDialog returnFocusRef={returnFocusRef} onClose={vi.fn()} />);

    await user.type(usernameField(), 'octocat');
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

    await user.type(usernameField(), 'octocat');
    await user.click(screen.getByRole('button', { name: 'Erase account data' }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(usePreferencesStore.getState().colorMode).toBe('dark');

    await user.click(screen.getByRole('button', { name: 'Erase account data' }));

    await waitFor(() => expect(erase).toHaveBeenCalledTimes(2));
    expect(useSessionStore.getState().signOutError).toBeNull();
  });
});
