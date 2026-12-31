import { CheckIcon } from '@primer/octicons-react';
import { ActionBar } from '@primer/react';
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { usePreferencesStore } from '../store/preferences-store';
import { ShortcutIconButton } from './shortcut-icon-button';

describe.each([
  { name: 'IconButton', inActionBar: false },
  { name: 'ActionBar.IconButton', inActionBar: true },
])('$name', ({ inActionBar }) => {
  function renderButton() {
    const button = <ShortcutIconButton icon={CheckIcon} aria-label="Mark as done" shortcut="done" inActionBar={inActionBar} />;
    render(inActionBar ? <ActionBar aria-label="Test actions">{button}</ActionBar> : button);
  }

  it('should name the button with no key while single-key shortcuts are off', () => {
    usePreferencesStore.setState({ singleKeyShortcuts: false });
    renderButton();

    const button = screen.getByRole('button', { name: 'Mark as done' });
    expect(button).toHaveAccessibleDescription('');
  });

  it('should add the key to the name once, with no description, while single-key shortcuts are on', () => {
    usePreferencesStore.setState({ singleKeyShortcuts: true });
    renderButton();

    const button = screen.getByRole('button', { name: /^Mark as done\s*\(e\)$/i });
    expect(button).toHaveAccessibleDescription('');
  });
});

it('should update the keyboard hint when the shortcuts preference changes', () => {
  usePreferencesStore.setState({ singleKeyShortcuts: false });
  render(<ShortcutIconButton icon={CheckIcon} aria-label="Mark as done" shortcut="done" />);

  const button = screen.getByRole('button', { name: 'Mark as done' });

  act(() => {
    usePreferencesStore.setState({ singleKeyShortcuts: true });
  });

  expect(button).toHaveAccessibleName(/^Mark as done\s*\(e\)$/i);
});
