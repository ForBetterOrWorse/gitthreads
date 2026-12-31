import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { usePreferencesStore } from '../../store/preferences-store';
import { GeneralSettings } from './general-settings';

describe('GeneralSettings', () => {
  beforeEach(() => {
    usePreferencesStore.setState({ colorMode: 'auto' });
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

    await user.click(screen.getByRole('button', { name: /^Theme: / }));
    await user.click(await screen.findByRole('menuitemradio', { name: label }));

    expect(usePreferencesStore.getState().colorMode).toBe(colorMode);
  });
});
