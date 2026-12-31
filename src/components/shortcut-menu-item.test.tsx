import { ActionList, ActionMenu } from '@primer/react';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { it, expect } from 'vitest';
import { usePreferencesStore } from '../store/preferences-store';
import { ShortcutMenuItem } from './shortcut-menu-item';

it('should update the menu shortcut hint when the preference changes', async () => {
  const user = userEvent.setup();
  usePreferencesStore.setState({ singleKeyShortcuts: false });
  render(
    <ActionMenu>
      <ActionMenu.Button>Menu</ActionMenu.Button>
      <ActionMenu.Overlay>
        <ActionList>
          <ShortcutMenuItem shortcut="goToInbox">Inbox</ShortcutMenuItem>
        </ActionList>
      </ActionMenu.Overlay>
    </ActionMenu>
  );

  await user.click(screen.getByRole('button', { name: 'Menu' }));
  const item = screen.getByRole('menuitem', { name: 'Inbox' });
  expect(within(item).queryByText('g')).not.toBeInTheDocument();

  act(() => usePreferencesStore.setState({ singleKeyShortcuts: true }));
  expect(within(item).getByText('g')).toBeInTheDocument();
  expect(within(item).getByText('n')).toBeInTheDocument();

  act(() => usePreferencesStore.setState({ singleKeyShortcuts: false }));
  expect(within(item).queryByText('g')).not.toBeInTheDocument();
});
