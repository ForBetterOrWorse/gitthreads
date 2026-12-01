import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { useSessionStore } from '../../store/session-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { OtherAccountBanner } from './other-account-banner';

describe('OtherAccountBanner', () => {
  beforeEach(() => {
    useSessionStore.setState({ signOutError: null });
  });

  it.each([
    ['credentialAccess', "Couldn't sign out. Allow access when your computer asks, so GitThreads can remove your saved sign-in."],
    ['other', "Couldn't sign out."],
  ] as const)('should show the %s failure text when signing out fails', async (kind, text) => {
    const user = userEvent.setup();
    installTauriMocks({
      sign_out: () => {
        throw { kind };
      },
    });
    render(<OtherAccountBanner signedIn="octocat" attempted="hubot" />);

    await user.click(screen.getAllByRole('button', { name: 'Sign out' })[0]);

    expect(await screen.findByText(text)).toBeInTheDocument();
  });
});
