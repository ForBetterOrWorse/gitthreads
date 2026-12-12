import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { usePreferencesStore } from '../../store/preferences-store';
import { BulkActionBar, type BulkActionKind } from './bulk-action-bar';

describe('BulkActionBar', () => {
  beforeEach(() => {
    usePreferencesStore.setState({ singleKeyShortcuts: false });
  });

  it.each<[string, BulkActionKind]>([
    ['Mark as done', 'done'],
    ['Mark as read', 'read'],
    ['Unsubscribe', 'unsubscribe'],
  ])('should call onAction with the kind when %s is clicked', async (label, kind) => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    render(<BulkActionBar onAction={onAction} onOpen={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: label }));

    expect(onAction).toHaveBeenCalledExactlyOnceWith(kind);
  });

  it.each<[string, BulkActionKind]>([
    ['Mark as unread', 'unread'],
    ['Subscribe', 'subscribe'],
    ['Bookmark', 'bookmark'],
  ])('should call onAction with the kind when %s is picked from the more menu', async (label, kind) => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    render(<BulkActionBar onAction={onAction} onOpen={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: 'More bulk actions' }));
    await user.click(screen.getByRole('menuitem', { name: label }));

    expect(onAction).toHaveBeenCalledExactlyOnceWith(kind);
  });

  it.each<[string, string | null]>([
    ['available', null],
    ['unavailable', 'Unavailable offline'],
  ])('should call onOpen from the more menu when actions are %s', async (_name, unavailableReason) => {
    const user = userEvent.setup();
    const onOpen = vi.fn();
    render(<BulkActionBar onAction={vi.fn()} onOpen={onOpen} unavailableReason={unavailableReason} />);

    await user.click(screen.getByRole('button', { name: 'More bulk actions' }));
    await user.click(screen.getByRole('menuitem', { name: /Open on GitHub/ }));

    expect(onOpen).toHaveBeenCalledOnce();
  });

  it('should make every bar action unavailable with the reason and ignore activation', async () => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    render(<BulkActionBar onAction={onAction} onOpen={vi.fn()} unavailableReason="Unavailable offline" />);

    for (const label of ['Mark as done', 'Mark as read', 'Unsubscribe']) {
      const button = screen.getByRole('button', { name: label });
      await user.click(button);
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).not.toHaveAttribute('disabled');
      button.focus();
      expect(button).toHaveFocus();
      expect(button).toHaveAccessibleDescription('Unavailable offline');
    }
    expect(onAction).not.toHaveBeenCalled();
  });

  it('should ignore Subscribe but run Mark as unread and Bookmark from the menu while GitHub is unavailable', async () => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    render(<BulkActionBar onAction={onAction} onOpen={vi.fn()} unavailableReason="Unavailable offline" />);

    await user.click(screen.getByRole('button', { name: 'More bulk actions' }));
    await user.click(screen.getByRole('menuitem', { name: /Subscribe/ }));
    expect(onAction).not.toHaveBeenCalled();

    await user.click(screen.getByRole('menuitem', { name: /Mark as unread/ }));
    expect(onAction).toHaveBeenCalledExactlyOnceWith('unread');
  });

  it.each<[string, boolean]>([
    ['on', true],
    ['off', false],
  ])('should show the key hints in the more menu only when shortcuts are %s', async (_name, singleKeyShortcuts) => {
    const user = userEvent.setup();
    usePreferencesStore.setState({ singleKeyShortcuts });
    render(<BulkActionBar onAction={vi.fn()} onOpen={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: 'More bulk actions' }));

    expect(within(screen.getByRole('menuitem', { name: /Mark as unread/ })).queryByText('R') !== null).toBe(singleKeyShortcuts);
    expect(within(screen.getByRole('menuitem', { name: /Bookmark/ })).queryByText('B') !== null).toBe(singleKeyShortcuts);
  });
});
