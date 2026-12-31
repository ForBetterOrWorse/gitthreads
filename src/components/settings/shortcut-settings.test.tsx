import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { usePreferencesStore } from '../../store/preferences-store';
import { LiveRegion } from '../live-region/live-region';
import { ShortcutSettings } from './shortcut-settings';

describe('ShortcutSettings', () => {
  beforeEach(() => {
    usePreferencesStore.setState({ singleKeyShortcuts: false, shortcutKeys: {} });
  });

  it('should flip the keyboard shortcuts preference when the toggle is switched', async () => {
    const user = userEvent.setup();
    render(<ShortcutSettings />);
    const toggle = screen.getByRole('button', { name: 'Keyboard shortcuts' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');

    await user.click(toggle);
    expect(usePreferencesStore.getState().singleKeyShortcuts).toBe(true);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');

    await user.click(toggle);
    expect(usePreferencesStore.getState().singleKeyShortcuts).toBe(false);
  });

  it.each([
    [false, true],
    [true, false],
  ])('should keep the list and show the banner only while off, with shortcuts on: %s', (singleKeyShortcuts, banner) => {
    usePreferencesStore.setState({ singleKeyShortcuts });
    render(<ShortcutSettings />);

    expect(screen.queryByText("You can still change the mapping, but the shortcuts won't work until you turn them on.") !== null).toBe(banner);
    expect(screen.getByRole('textbox', { name: 'Search shortcuts by action or key' })).toBeInTheDocument();
    expect(screen.getByText('Mark as done')).toBeInTheDocument();
  });

  it('should reset every key only after the user confirms, and then focus the filter', async () => {
    const user = userEvent.setup();
    usePreferencesStore.setState({ shortcutKeys: { done: 'g e', read: null } });
    render(<ShortcutSettings />);

    await user.click(screen.getByRole('button', { name: 'Reset all to default' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(usePreferencesStore.getState().shortcutKeys).toEqual({ done: 'g e', read: null });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reset all to default' })).toHaveFocus());

    await user.click(screen.getByRole('button', { name: 'Reset all to default' }));
    await user.click(await screen.findByRole('button', { name: 'Reset all shortcuts' }));

    expect(usePreferencesStore.getState().shortcutKeys).toEqual({});
    expect(screen.queryByRole('button', { name: 'Reset all to default' })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Search shortcuts by action or key' })).toHaveFocus());
  });

  it.each([
    ['bookmark', '2 shortcuts match "bookmark"', null],
    ['zzz', 'No shortcuts match "zzz"', "Your search didn't match any shortcuts."],
  ])('should announce how many shortcuts match %s', async (query, announced, shown) => {
    const user = userEvent.setup();
    render(
      <>
        <LiveRegion />
        <ShortcutSettings />
      </>
    );

    await user.type(screen.getByRole('textbox', { name: 'Search shortcuts by action or key' }), query);

    expect(await screen.findByText(announced)).toBeInTheDocument();
    expect(screen.queryByText("Your search didn't match any shortcuts.")?.textContent ?? null).toBe(shown);
  });
});
