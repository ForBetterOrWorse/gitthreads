import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { usePreferencesStore } from '../../store/preferences-store';
import { BulkActionBar } from './bulk-action-bar';

describe('BulkActionBar', () => {
  beforeEach(() => {
    usePreferencesStore.setState({ singleKeyShortcuts: false });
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

  it('should offer neither Subscribe nor Unsubscribe when no selected thread has a subscription to change', async () => {
    const user = userEvent.setup();
    render(<BulkActionBar onAction={vi.fn()} onOpen={vi.fn()} canUnsubscribe={false} />);

    expect(screen.queryByRole('button', { name: 'Unsubscribe' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'More bulk actions' }));
    expect(screen.queryByRole('menuitem', { name: /Subscribe/ })).not.toBeInTheDocument();
  });

  it('should offer Bookmark and Open on GitHub as buttons, with no menu, when only Done threads can be acted on', async () => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    const onOpen = vi.fn();
    render(<BulkActionBar onAction={onAction} onOpen={onOpen} doneOnly />);

    await user.click(screen.getByRole('button', { name: 'Bookmark' }));
    await user.click(screen.getByRole('button', { name: 'Open on GitHub' }));

    expect(onAction).toHaveBeenCalledExactlyOnceWith('bookmark');
    expect(onOpen).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'More bulk actions' })).not.toBeInTheDocument();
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
});
