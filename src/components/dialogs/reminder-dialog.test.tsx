import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { useKeyboardShortcuts } from '../../hooks/use-keyboard-shortcuts';
import { useInboxStore } from '../../store/inbox-store';
import { usePreferencesStore } from '../../store/preferences-store';
import { useViewStore } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { makeThread } from '../conversation/conversation-fixtures';
import { ThreadList } from '../thread-list/thread-list';
import { ReminderDialog } from './reminder-dialog';

function Harness() {
  useKeyboardShortcuts({ onOpenSettings: () => undefined, onShowShortcuts: () => {} });
  return (
    <>
      <ThreadList />
      <ReminderDialog />
    </>
  );
}

/** Opens the dialog on Custom, with the keyboard, and returns the field's parts by name. */
async function openCustom(user: ReturnType<typeof userEvent.setup>) {
  const dialog = await screen.findByRole('dialog');
  await waitFor(() => expect(within(dialog).getByRole('radio', { name: 'Later today' })).toHaveFocus());
  // Up from the first option wraps to the last, Custom.
  await user.keyboard('{ArrowUp}');
  expect(within(dialog).getByRole('radio', { name: 'Custom' })).toBeChecked();
  return (name: string) => within(dialog).getByRole('spinbutton', { name: new RegExp(`^${name},.*Date and time`) });
}

describe('ReminderDialog', () => {
  // jsdom has no layout, and the list renders no rows in a scroller of no height.
  const originalHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 600 });
  });
  afterAll(() => {
    if (originalHeight) {
      Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalHeight);
    } else {
      delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
    }
  });

  const thread = makeThread({ title: 'Flaky test' });
  const setReminder = vi.fn();
  const removeReminder = vi.fn();

  beforeEach(() => {
    // A Wednesday morning. Only the clock is faked.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 0, 14, 10, 0));
    useInboxStore.setState(useInboxStore.getInitialState(), true);
    useViewStore.setState(useViewStore.getInitialState(), true);
    usePreferencesStore.setState({ singleKeyShortcuts: true });
    useInboxStore.setState({ threads: [thread], loaded: true });
    setReminder.mockReset().mockImplementation(({ dueAt }: { dueAt: string }) => ({ threads: [{ ...thread, reminder: { dueAt, isDue: false, leavesAt: null } }], removedRowKeys: [] }));
    removeReminder.mockReset().mockReturnValue({ threads: [thread], removedRowKeys: [] });
    installTauriMocks({ set_reminder: setReminder, remove_reminder: removeReminder });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should set, change, and remove a reminder with the keyboard, returning focus to the row', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const row = screen.getByRole('row', { name: /Flaky test/ });
    act(() => row.focus());

    await user.keyboard('h');
    const setDialog = await screen.findByRole('dialog', { name: 'Set reminder' });
    await waitFor(() => expect(within(setDialog).getByRole('radio', { name: 'Later today' })).toHaveFocus());
    expect(within(setDialog).queryByRole('button', { name: 'Remove reminder' })).not.toBeInTheDocument();
    // Past Cancel, to the button that sets it.
    await user.tab();
    await user.tab();
    await user.keyboard('{Enter}');

    expect(setReminder).toHaveBeenLastCalledWith({ ids: thread.notificationIds, dueAt: new Date(2026, 0, 14, 13, 0).toISOString() });
    await waitFor(() => expect(row).toHaveFocus());

    await user.keyboard('h');
    const change = await screen.findByRole('dialog', { name: 'Change reminder' });
    // A set reminder starts on its banner, so move to the choices.
    await waitFor(() => expect(within(change).getByRole('region', { name: 'Current reminder' })).toHaveFocus());
    act(() => within(change).getByRole('radio', { name: 'Later today' }).focus());
    const part = await openCustom(user);
    await user.tab();
    expect(part('month')).toHaveFocus();
    // Three days ahead at 9:00 AM.
    expect(['month', 'day', 'year', 'hour', 'minute', 'AM/PM'].map((name) => part(name).textContent)).toEqual(['Jan', '17', '2026', '9', '00', 'AM']);
    // Each full part moves focus to the next.
    await user.keyboard('02012026');
    await user.keyboard('0830a');
    // Past Cancel, to the button that sets it.
    await user.tab();
    await user.tab();
    await user.keyboard('{Enter}');

    expect(setReminder).toHaveBeenLastCalledWith({ ids: thread.notificationIds, dueAt: new Date(2026, 1, 1, 8, 30).toISOString() });
    await waitFor(() => expect(row).toHaveFocus());

    await user.keyboard('h');
    const again = await screen.findByRole('dialog', { name: 'Change reminder' });
    const current = within(again).getByRole('region', { name: 'Current reminder' });
    await waitFor(() => expect(current).toHaveFocus());
    expect(current).toHaveAccessibleDescription(/^Set for /);
    // Return on the banner must not remove anything.
    await user.keyboard('{Enter}');
    expect(removeReminder).not.toHaveBeenCalled();
    // The banner renders its button twice and CSS shows one, which jsdom doesn't apply, so it takes two Tabs here.
    await user.tab();
    await user.tab();
    const [, shown] = within(again).getAllByRole('button', { name: 'Remove reminder' });
    expect(shown).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(removeReminder).toHaveBeenCalledExactlyOnceWith({ ids: thread.notificationIds });
    await waitFor(() => expect(row).toHaveFocus());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('should ask for a part left blank, saving nothing until it is filled in again', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    act(() => useViewStore.getState().openReminderDialog(thread.rowKey, null));
    const part = await openCustom(user);
    await user.tab();
    await user.tab();
    expect(part('day')).toHaveFocus();
    await user.keyboard('{Backspace}{Backspace}');
    await user.click(screen.getByRole('button', { name: 'Set reminder' }));

    expect(setReminder).not.toHaveBeenCalled();
    expect(part('month')).toHaveFocus();
    expect(part('month')).toHaveAccessibleDescription(expect.stringContaining('Enter a date and time.'));
    expect(part('month')).toBeInvalid();

    // The same day as before, which leaves the last complete time unchanged.
    await user.tab();
    await user.keyboard('17');
    expect(screen.queryByText('Enter a date and time.')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Set reminder' }));

    expect(setReminder).toHaveBeenCalledExactlyOnceWith({ ids: thread.notificationIds, dueAt: new Date(2026, 0, 17, 9, 0).toISOString() });
  });

  it("should show the corrected day after a day the month doesn't have, then save it", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    act(() => useViewStore.getState().openReminderDialog(thread.rowKey, null));
    const part = await openCustom(user);
    await user.tab();
    await user.keyboard('02312026');
    // Past the hour, minute, AM/PM, and Cancel, to the button that sets it.
    for (let presses = 0; presses < 4; presses += 1) {
      await user.tab();
    }
    expect(part('day')).toHaveTextContent('28');
    await user.keyboard('{Enter}');

    expect(setReminder).toHaveBeenCalledExactlyOnceWith({ ids: thread.notificationIds, dueAt: new Date(2026, 1, 28, 9, 0).toISOString() });
  });

  it.each([
    { keys: 'f', month: 'Feb', next: true },
    { keys: 'ju', month: 'Jun', next: false },
    { keys: 'jul', month: 'Jul', next: true },
    // The letters left over after the month is known don't change the day.
    { keys: 'December', month: 'Dec', next: true },
    { keys: 'jd', month: 'Dec', next: true },
    { keys: '1', month: 'Jan', next: false },
    { keys: '12', month: 'Dec', next: true },
    { keys: '03', month: 'Mar', next: true },
    { keys: '12{Shift>}{Tab}{/Shift}{Backspace}', month: 'mm', next: false },
    { keys: '1{Backspace}2', month: 'Feb', next: true },
  ])('should show $month after typing $keys in the month', async ({ keys, month, next }) => {
    const user = userEvent.setup();
    render(<Harness />);
    act(() => useViewStore.getState().openReminderDialog(thread.rowKey, null));
    const part = await openCustom(user);
    await user.tab();
    await user.keyboard(keys);

    expect(part('month')).toHaveTextContent(month);
    expect(part('day')).toHaveTextContent('17');
    expect(part(next ? 'day' : 'month')).toHaveFocus();
  });

  it('should not save on Return from an option or a part of the date, where it confirms the part', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    act(() => useViewStore.getState().openReminderDialog(thread.rowKey, null));
    const part = await openCustom(user);
    // user-event doesn't submit a form from a radio button, as browsers do, so check that the key's default is stopped.
    expect(fireEvent.keyDown(screen.getByRole('radio', { name: 'Custom' }), { key: 'Enter' })).toBe(false);
    await user.tab();
    // Could still become 10, 11, or 12, so focus stays until Return.
    await user.keyboard('1');
    expect(part('month')).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(part('day')).toHaveFocus();
    act(() => part('AM/PM').focus());
    await user.keyboard('{Enter}');
    expect(part('AM/PM')).toHaveFocus();

    expect(setReminder).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('should close on Escape from the custom field', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    act(() => useViewStore.getState().openReminderDialog(thread.rowKey, null));
    const part = await openCustom(user);
    await user.tab();
    expect(part('month')).toHaveFocus();
    await user.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(setReminder).not.toHaveBeenCalled();
  });

  it.each([
    { state: 'due', reminder: { dueAt: '2026-01-14T09:00:00Z', isDue: true, leavesAt: null } },
    { state: 'opened', reminder: { dueAt: '2026-01-14T09:00:00Z', isDue: false, leavesAt: '2026-01-21T15:00:00Z' } },
  ])('should open as if no reminder was set for a $state reminder', async ({ reminder }) => {
    useInboxStore.setState({ threads: [{ ...thread, reminder }] });
    render(<Harness />);

    act(() => useViewStore.getState().openReminderDialog(thread.rowKey, null));

    const dialog = await screen.findByRole('dialog', { name: 'Set reminder' });
    expect(within(dialog).getByRole('group', { name: 'Time' })).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Remove reminder' })).not.toBeInTheDocument();
  });

  it('should return focus to More actions after opening from its menu', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const moreActions = screen.getByRole('button', { name: 'More actions' });

    await user.click(moreActions);
    await user.click(screen.getByRole('menuitem', { name: /^Set reminder/ }));
    await screen.findByRole('dialog', { name: 'Set reminder' });
    await user.keyboard('{Escape}');

    await waitFor(() => expect(moreActions).toHaveFocus());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
