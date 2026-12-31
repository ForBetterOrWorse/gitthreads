import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ShortcutKeys } from '../../keyboard/shortcut-keys';
import { usePreferencesStore } from '../../store/preferences-store';
import { LiveRegion } from '../live-region/live-region';
import { ShortcutSettings } from './shortcut-settings';

const keys = () => usePreferencesStore.getState().shortcutKeys;
const button = (name: string) => screen.getByRole('button', { name });
const field = (label = 'Mark as done') => screen.getByRole('textbox', { name: `New shortcut for ${label}` });
const pencil = (label = 'Mark as done') => button(`Change shortcut for ${label}`);

async function open(shortcutKeys: ShortcutKeys = {}, label = 'Mark as done') {
  usePreferencesStore.setState({ shortcutKeys });
  const user = userEvent.setup();
  render(
    <>
      <LiveRegion />
      <ShortcutSettings />
    </>
  );
  await user.click(pencil(label));
  return user;
}

describe('ShortcutRow', () => {
  beforeEach(() => {
    usePreferencesStore.setState({ singleKeyShortcuts: true, shortcutKeys: {} });
  });

  it.each([
    ['a single key', 'j', 'j'],
    ['a Mod key', '{Control>}j{/Control}', 'Mod+J'],
    ['a key with Alt', '{Alt>}j{/Alt}', 'Alt+J'],
    ['g with a second key', 'g{Shift>}N{/Shift}', 'g Shift+N'],
    ['a Mod key after g', 'g{Control>}j{/Control}', 'Mod+J'],
  ])('should record and save %s', async (_name, typed, saved) => {
    const user = await open();
    expect(field()).toHaveFocus();

    await user.keyboard(typed);
    await user.keyboard('{Enter}');

    expect(keys()).toEqual({ done: saved });
    expect(pencil()).toHaveFocus();
  });

  it.each([
    ['with a key', {}, { done: 'm', unsubscribe: 'e' }, 'Unsubscribe uses this shortcut. If you save, Unsubscribe gets e instead.'],
    ['with no key', { done: null }, { done: 'm', unsubscribe: null }, 'Unsubscribe uses this shortcut. If you save, Unsubscribe has no shortcut.'],
  ])('should take a key from another action, for an action %s', async (_name, before, after, warning) => {
    const user = await open(before);

    await user.keyboard('m');
    expect(await screen.findByText(`m. ${warning}`)).toBeInTheDocument();
    expect(keys()).toEqual(before);
    await user.click(button('Save'));

    expect(keys()).toEqual(after);
    expect(await screen.findByText('Mark as done now uses m.')).toBeInTheDocument();
  });

  it.each([
    ['a reserved key', '{Control>}c{/Control}', 'control c is reserved for your computer and text editing. Try another shortcut.'],
    ['Shift+G', '{Shift>}G{/Shift}', "shift g can't be used, because G starts shortcuts with two keys. Try another shortcut."],
    ['an arrow', '{ArrowDown}', "down arrow can't be used in a shortcut. Try a letter, number, or symbol."],
    ['a symbol with Alt', '{Alt>}/{/Alt}', 'alt works only with letters and numbers. Try another shortcut.'],
    ['g alone', 'g', 'g. Press the second key.'],
  ])('should save nothing after %s', async (_name, typed, announced) => {
    const user = await open();

    await user.keyboard(`j${typed}`);
    expect(await screen.findByText(announced, { selector: '[aria-live]' })).toBeInTheDocument();
    expect(button('Save')).toHaveAttribute('aria-disabled', 'true');
    expect(button('Save')).toHaveAccessibleDescription(/./);
    await user.click(button('Save'));
    expect(field()).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(keys()).toEqual({});
    expect(field()).toHaveFocus();
  });

  it('should leave the field with Tab and cancel with Escape from a button', async () => {
    const user = await open();

    await user.keyboard('j');
    await user.tab();
    expect(button('Save')).toHaveFocus();
    // Tab moved on without counting as a press.
    expect(button('Save')).toHaveAttribute('aria-disabled', 'false');
    await user.keyboard('{Escape}');

    expect(keys()).toEqual({});
    expect(screen.queryByRole('textbox', { name: 'New shortcut for Mark as done' })).not.toBeInTheDocument();
    expect(pencil()).toHaveFocus();
  });

  it('should keep one row open, and close it when the search changes', async () => {
    const user = await open();

    await user.click(pencil('Mark as read'));
    expect(screen.queryByRole('textbox', { name: 'New shortcut for Mark as done' })).not.toBeInTheDocument();
    expect(field('Mark as read')).toHaveFocus();

    await user.type(screen.getByRole('textbox', { name: 'Search shortcuts by action or key' }), 'mark');
    expect(screen.queryByRole('textbox', { name: 'New shortcut for Mark as read' })).not.toBeInTheDocument();
  });

  it('should keep a row whose new key no longer matches the search, so focus returns to it', async () => {
    const user = userEvent.setup();
    render(<ShortcutSettings />);
    await user.type(screen.getByRole('textbox', { name: 'Search shortcuts by action or key' }), 'shift m');
    await user.click(pencil('Subscribe'));

    await user.keyboard('j{Enter}');

    expect(keys()).toEqual({ subscribe: 'j' });
    expect(pencil('Subscribe')).toHaveFocus();
  });

  it('should show a modifier only while it is held, and keep a recorded key when one is pressed', async () => {
    const user = await open();

    await user.keyboard('{Shift>}');
    expect(field()).not.toHaveAttribute('placeholder');
    await user.keyboard('{/Shift}');
    expect(field()).toHaveAttribute('placeholder', 'Press a shortcut');
    await user.keyboard('j{Control}{Enter}');

    expect(keys()).toEqual({ done: 'j' });
  });

  it.each([
    ['a recorded key', 'j'],
    ['a refused key', '{ArrowDown}'],
    ['g, which waits for a second key', 'g'],
  ])('should clear %s with Backspace', async (_name, typed) => {
    const user = await open();

    await user.keyboard(`${typed}{Backspace}`);
    expect(field()).toHaveAttribute('placeholder', 'Press a shortcut');
    expect(field()).not.toHaveAccessibleDescription();
    await user.keyboard('{Enter}');
    expect(keys()).toEqual({});

    await user.keyboard('j{Enter}');
    expect(keys()).toEqual({ done: 'j' });
  });

  it('should remove a key', async () => {
    const user = userEvent.setup();
    render(
      <>
        <LiveRegion />
        <ShortcutSettings />
      </>
    );

    await user.click(button('Remove shortcut for Mark as done'));

    expect(keys()).toEqual({ done: null });
    expect(await screen.findByText('Mark as done has no shortcut.')).toBeInTheDocument();
    expect(pencil()).toHaveFocus();
  });

  it('should bring back a removed key at once', async () => {
    usePreferencesStore.setState({ shortcutKeys: { done: null } });
    const user = userEvent.setup();
    render(<ShortcutSettings />);

    await user.click(button('Reset to default: Mark as done'));

    expect(keys()).toEqual({});
    expect(pencil()).toHaveFocus();
    expect(button('Remove shortcut for Mark as done')).toBeInTheDocument();
  });

  it('should ask before bringing back a removed key that another action has', async () => {
    usePreferencesStore.setState({ shortcutKeys: { done: null, read: 'e' } });
    const user = userEvent.setup();
    render(<ShortcutSettings />);

    await user.click(button('Reset to default: Mark as done'));
    expect(keys()).toEqual({ done: null, read: 'e' });
    expect(field()).toHaveAccessibleDescription(/Mark as read uses this shortcut/);
    await user.keyboard('{Enter}');

    expect(keys()).toEqual({ read: null });
  });

  it('should offer the default only for a changed key, and write it on Save', async () => {
    const user = await open({ done: 'j' });

    await user.click(button('Reset to default'));
    expect(keys()).toEqual({ done: 'j' });
    expect(field()).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(keys()).toEqual({});

    await user.click(pencil());
    expect(screen.queryByRole('button', { name: 'Reset to default' })).not.toBeInTheDocument();
  });

  it('should warn before a reset takes the default key from another action', async () => {
    const user = await open({ done: 'j', read: 'e' });

    await user.click(button('Reset to default'));
    expect(field()).toHaveAccessibleDescription(/Mark as read uses this shortcut/);
    await user.click(button('Save'));

    expect(keys()).toEqual({ read: 'j' });
  });
});
