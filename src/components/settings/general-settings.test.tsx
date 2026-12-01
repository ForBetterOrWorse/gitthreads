import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { usePreferencesStore } from '../../store/preferences-store';
import { GeneralSettings } from './general-settings';

describe('GeneralSettings', () => {
  beforeEach(() => {
    usePreferencesStore.setState({ singleKeyShortcuts: false, colorMode: 'auto' });
  });

  it('should flip the keyboard shortcuts preference when the toggle is switched', async () => {
    const user = userEvent.setup();
    render(<GeneralSettings />);
    const toggle = screen.getByRole('button', { name: 'Keyboard shortcuts' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');

    await user.click(toggle);
    expect(usePreferencesStore.getState().singleKeyShortcuts).toBe(true);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');

    await user.click(toggle);
    expect(usePreferencesStore.getState().singleKeyShortcuts).toBe(false);
  });

  it.each([
    ['Light', 'light'],
    ['Dark', 'dark'],
    ['Dark dimmed', 'dark_dimmed'],
    ['System', 'auto'],
  ] as const)('should apply the %s theme at once', async (label, colorMode) => {
    const user = userEvent.setup();
    usePreferencesStore.setState({ colorMode: colorMode === 'dark' ? 'light' : 'dark' });
    render(<GeneralSettings />);

    await user.selectOptions(screen.getByRole('combobox', { name: 'Theme' }), label);

    expect(usePreferencesStore.getState().colorMode).toBe(colorMode);
  });

  it('should show the current theme as selected', () => {
    usePreferencesStore.setState({ colorMode: 'dark_dimmed' });
    render(<GeneralSettings />);

    expect(screen.getByRole('combobox', { name: 'Theme' })).toHaveValue('dark_dimmed');
  });

  it('should focus the theme selector when its label is clicked', async () => {
    const user = userEvent.setup();
    render(<GeneralSettings />);

    await user.click(screen.getByText('Theme'));

    expect(screen.getByRole('combobox', { name: 'Theme' })).toHaveFocus();
  });
});
