import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ListItem } from '../../inbox/select-items';
import { makeThread } from '../conversation/conversation-fixtures';
import { ThreadRow } from './thread-row';

const attention = { category: 'review-requested' as const, events: [{ id: 'e1', createdAt: '2026-06-02T12:00:00Z' }], latestEventAt: '2026-06-02T12:00:00Z', unread: true };

function setupRow(item: ListItem, props: Partial<Parameters<typeof ThreadRow>[0]> = {}) {
  const handlers = { onToggleSelect: vi.fn(), registerRow: vi.fn(), onOpen: vi.fn(), onKeyDown: vi.fn(), onFocusRow: vi.fn(), onAction: vi.fn() };
  render(<ThreadRow item={item} index={0} offset={0} showRepoName open={false} tabbable selected={false} unavailableReason={null} {...handlers} {...props} />);
  return handlers;
}

describe('ThreadRow', () => {
  it('should show the category label of an attention item in the parent Need attention view', () => {
    const thread = makeThread({ id: 't1' });
    setupRow({ key: 't1:review-requested', thread, attention }, { showCategory: true });

    expect(screen.getByText('Requested your review')).toBeInTheDocument();
    expect(screen.getByRole('row').getAttribute('aria-label')).toContain('Requested your review');
  });

  it('should leave out the category label in a category view', () => {
    const thread = makeThread({ id: 't1' });
    setupRow({ key: 't1:review-requested', thread, attention });

    expect(screen.queryByText('Requested your review')).not.toBeInTheDocument();
  });

  it('should take the unread state of an attention item, not of its thread', () => {
    const thread = makeThread({ id: 't1', unread: false });
    setupRow({ key: 't1:review-requested', thread, attention });

    expect(screen.getByRole('row')).toHaveAccessibleName(/^Unread, /);
  });

  it('should report the item key when opened, selected, and acted on', async () => {
    const user = userEvent.setup();
    const thread = makeThread({ id: 't1' });
    const handlers = setupRow({ key: 't1:review-requested', thread, attention });

    await user.click(screen.getByRole('row'));
    await user.click(screen.getByRole('button', { name: 'Mark as done' }));
    await user.click(screen.getByRole('checkbox'));

    expect(handlers.onOpen).toHaveBeenCalledWith('t1:review-requested');
    expect(handlers.onAction).toHaveBeenCalledWith('done', 't1:review-requested');
    expect(handlers.onToggleSelect).toHaveBeenCalledWith('t1:review-requested', false);
  });

  it('should run a More actions item without opening the thread', async () => {
    const user = userEvent.setup();
    const handlers = setupRow({ key: 't1', thread: makeThread({ id: 't1', unsubscribed: false }), attention: null });

    await user.click(screen.getByRole('button', { name: 'More actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Unsubscribe' }));

    expect(handlers.onAction).toHaveBeenCalledExactlyOnceWith('unsubscribe', 't1');
    expect(handlers.onOpen).not.toHaveBeenCalled();
  });
});
