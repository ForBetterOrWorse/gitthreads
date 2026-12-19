import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Thread } from '../../ipc/bindings/Thread';
import { useInboxStore } from '../../store/inbox-store';
import { useViewStore } from '../../store/view-store';
import { ThreadList } from '../thread-list/thread-list';
import { InboxUpdates } from './inbox-updates';

function thread(id: string, title: string): Thread {
  return {
    id,
    repoFullName: 'acme/web',
    orgLogin: 'acme',
    orgAvatarUrl: '',
    repoName: 'web',
    isPrivate: false,
    subjectType: 'Issue',
    title,
    number: 1,
    reason: 'mention',
    ownerType: 'organization',
    attention: [],
    isAuthor: false,
    openedByBot: false,
    subjectState: null,
    isDraft: false,
    closeReason: null,
    unread: true,
    updatedAt: '2026-06-01T12:00:00Z',
    activityAt: '2026-06-01T12:00:00Z',
    updates: [],
    bookmarked: false,
    unsubscribed: false,
    isDone: false,
    newSince: null,
    branchDeletable: false,
  };
}

// jsdom has no layout, so the list's virtualizer reads its viewport size from `clientHeight`.
const originalHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 600 });
});
afterAll(() => {
  if (originalHeight) {
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalHeight);
  }
});

function hold(count: number) {
  const incoming = Array.from({ length: count }, (_, index) => thread(`new-${index}`, `New ${index}`));
  useInboxStore.setState({ incoming });
}

describe('InboxUpdates', () => {
  beforeEach(() => {
    useInboxStore.setState({ threads: [thread('old', 'Old')], incoming: null, pending: new Map() });
    useViewStore.setState({ nav: { kind: 'repo', repo: 'acme/web' }, query: 'old', focusedId: null, openId: null, selection: new Set() });
  });

  it('should render nothing while nothing is held', () => {
    render(<InboxUpdates />);

    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it.each([
    [1, '1 new notification'],
    [2, '2 new notifications'],
    [10, '10 new notifications'],
    [11, '10+ new notifications'],
  ])('should show %i held items as "%s" and name the button to load them', (count, text) => {
    hold(count);
    render(<InboxUpdates />);

    const button = screen.getByRole('button', { name: `Load ${text}` });
    expect(button).toHaveTextContent(text);
  });

  it('should show the Inbox with the search cleared and focus the first new row', async () => {
    const user = userEvent.setup();
    useInboxStore.setState({ incoming: [thread('old', 'Old'), thread('new', 'Fresh')] });
    render(
      <>
        <InboxUpdates />
        <section id="thread-list">
          <ThreadList />
        </section>
      </>
    );

    await user.click(screen.getByRole('button', { name: 'Load 1 new notification' }));

    expect(useViewStore.getState().nav).toEqual({ kind: 'inbox' });
    expect(useViewStore.getState().query).toBe('');
    await vi.waitFor(() => expect(screen.getByRole('row', { name: /Fresh/ })).toHaveFocus());
    expect(screen.queryByRole('button', { name: /Load/ })).not.toBeInTheDocument();
  });
});
