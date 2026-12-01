import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { LATEST_RELEASE_URL } from '../../release-page';
import { installTauriMocks } from '../../test/tauri-mocks';
import { OutOfDateScreen } from './out-of-date-screen';

describe('OutOfDateScreen', () => {
  it('should show the text and open the latest release page from the button', async () => {
    const user = userEvent.setup();
    const openLink = vi.fn();
    installTauriMocks({ open_link: openLink });
    render(<OutOfDateScreen />);

    expect(screen.getByRole('heading', { level: 1, name: 'This version of GitThreads is out of date.' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Get the latest version' }));

    expect(openLink).toHaveBeenCalledWith({ url: LATEST_RELEASE_URL });
  });

  it('should offer the address to copy when the link will not open', async () => {
    const user = userEvent.setup();
    installTauriMocks({
      open_link: () => {
        throw new Error('no browser');
      },
    });
    render(<OutOfDateScreen />);

    await user.click(screen.getByRole('button', { name: 'Get the latest version' }));

    expect(await screen.findByRole('region', { name: "Couldn't open GitHub" })).toHaveFocus();
    expect(screen.getByTestId('fallback-link')).toHaveTextContent(LATEST_RELEASE_URL);
  });
});
