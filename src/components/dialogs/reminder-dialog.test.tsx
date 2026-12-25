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
  useKeyboardShortcuts({ onShowShortcuts: () => {} });
  return (
    <>
      <ThreadList />
      <ReminderDialog />
    </>
  );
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
    const changeDialog = await screen.findByRole('dialog', { name: 'Change reminder' });
    await waitFor(() => expect(within(changeDialog).getByRole('radio', { name: 'Later today' })).toHaveFocus());
    // Up from the first option wraps to the last, Custom.
    await user.keyboard('{ArrowUp}');
    expect(within(changeDialog).getByRole('radio', { name: 'Custom' })).toBeChecked();
    const field = within(changeDialog).getByLabelText(/^Date and time/);
    await user.tab();
    expect(field).toHaveFocus();
    // Three days ahead at 9:00 AM.
    expect(field).toHaveValue('2026-01-17T09:00');
    fireEvent.change(field, { target: { value: '' } });
    await user.keyboard('{Enter}');

    expect(field).toHaveAccessibleDescription('Enter a date and time.');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(setReminder).toHaveBeenCalledTimes(1);

    fireEvent.change(field, { target: { value: '2026-02-01T08:30' } });
    await user.keyboard('{Enter}');

    expect(setReminder).toHaveBeenLastCalledWith({ ids: thread.notificationIds, dueAt: new Date(2026, 1, 1, 8, 30).toISOString() });
    await waitFor(() => expect(row).toHaveFocus());

    await user.keyboard('h');
    const again = await screen.findByRole('dialog', { name: 'Change reminder' });
    await waitFor(() => expect(within(again).getByRole('radio', { name: 'Later today' })).toHaveFocus());
    await user.tab({ shift: true });
    // The banner renders its button twice and CSS shows one, which jsdom doesn't apply.
    const [, shown] = within(again).getAllByRole('button', { name: 'Remove reminder' });
    expect(shown).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(removeReminder).toHaveBeenCalledExactlyOnceWith({ ids: thread.notificationIds });
    await waitFor(() => expect(row).toHaveFocus());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each([
    { state: 'due', reminder: { dueAt: '2026-01-14T09:00:00Z', isDue: true, leavesAt: null } },
    { state: 'opened', reminder: { dueAt: '2026-01-14T09:00:00Z', isDue: false, leavesAt: '2026-01-21T15:00:00Z' } },
  ])('should not offer to remove a $state reminder', async ({ reminder }) => {
    useInboxStore.setState({ threads: [{ ...thread, reminder }] });
    render(<Harness />);

    act(() => useViewStore.getState().openReminderDialog(thread.rowKey, null));

    const dialog = await screen.findByRole('dialog', { name: 'Change reminder' });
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
