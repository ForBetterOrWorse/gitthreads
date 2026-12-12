import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useInboxStore } from '../../store/inbox-store';
import { useSyncStore } from '../../store/sync-store';
import { useViewStore } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import type { ThreadAttention } from '../../ipc/bindings/ThreadAttention';
import { makeConversation, makeThread } from './conversation-fixtures';
import { ConversationHeader } from './conversation-header';

describe('ConversationHeader', () => {
  beforeEach(() => {
    useInboxStore.setState({ threads: [], pending: new Map() });
    useViewStore.setState({ linkFailure: null, failure: null, openId: null, selection: new Set() });
    useSyncStore.setState({ syncStatus: null });
  });

  it.each([
    { name: 'a merged pull request', conversation: { kind: 'pullRequest', state: 'merged' }, label: 'Merged' },
    { name: 'a pull request closed without merging', conversation: { kind: 'pullRequest', state: 'closed' }, label: 'Closed' },
    { name: 'an issue closed as completed', conversation: { kind: 'issue', state: 'closed', closeReason: 'completed' }, label: 'Closed' },
    { name: 'an issue closed as not planned', conversation: { kind: 'issue', state: 'closed', closeReason: 'not-planned' }, label: 'Closed' },
    { name: 'an issue closed as a duplicate', conversation: { kind: 'issue', state: 'closed', closeReason: 'duplicate' }, label: 'Closed' },
    { name: 'an issue closed with no reason', conversation: { kind: 'issue', state: 'closed', closeReason: null }, label: 'Closed' },
  ] as const)('should label $name as $label', ({ conversation, label }) => {
    render(<ConversationHeader thread={makeThread()} conversation={makeConversation(conversation)} unavailableReason={null} />);

    expect(within(screen.getByRole('banner')).getByText(label)).toBeInTheDocument();
  });

  it('should show the title with its number and the repository before the conversation loads', () => {
    render(<ConversationHeader thread={makeThread()} conversation={null} unavailableReason={null} />);

    expect(screen.getByRole('heading', { name: 'Fix the flaky test #42' })).toBeInTheDocument();
    expect(screen.getByText('acme/frontend')).toBeInTheDocument();
    expect(screen.queryByText('Open')).not.toBeInTheDocument();
  });

  it('should omit the number when the thread has none', () => {
    render(<ConversationHeader thread={makeThread({ number: null })} conversation={null} unavailableReason={null} />);

    expect(screen.getByRole('heading', { name: 'Fix the flaky test' })).toBeInTheDocument();
  });

  it.each(['open', 'closed', 'merged', 'draft'] as const)('should show the %s state label', (state) => {
    render(<ConversationHeader thread={makeThread()} conversation={makeConversation({ state })} unavailableReason={null} />);

    expect(screen.getByText(state.charAt(0).toUpperCase() + state.slice(1))).toBeInTheDocument();
  });

  it('should run Mark as done through the store', async () => {
    const user = userEvent.setup();
    const markDone = vi.fn(() => ({ threads: [], removedThreadIds: [] }));
    installTauriMocks({ mark_done: markDone });
    useInboxStore.setState({ threads: [makeThread()] });
    render(<ConversationHeader thread={makeThread()} conversation={null} unavailableReason={null} />);

    await user.click(screen.getByRole('button', { name: 'Mark as done' }));

    await vi.waitFor(() => expect(markDone).toHaveBeenCalledWith({ ids: ['t1'] }));
  });

  it('should offer only the bookmark toggle on a Done bookmarked thread', () => {
    render(<ConversationHeader thread={makeThread({ isDone: true, bookmarked: true })} conversation={null} unavailableReason={null} />);

    expect(screen.getByRole('button', { name: 'Remove bookmark' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark as done' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Unsubscribe' })).not.toBeInTheDocument();
  });

  it('should offer Subscribe instead of Unsubscribe on an unsubscribed thread and run it', async () => {
    const user = userEvent.setup();
    const subscribe = vi.fn(() => ({ threads: [], removedThreadIds: [] }));
    installTauriMocks({ subscribe });
    const thread = makeThread({ unsubscribed: true });
    useInboxStore.setState({ threads: [thread] });
    render(<ConversationHeader thread={thread} conversation={null} unavailableReason={null} />);

    expect(screen.queryByRole('button', { name: 'Unsubscribe' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Subscribe' }));

    await vi.waitFor(() => expect(subscribe).toHaveBeenCalledWith({ ids: ['t1'] }));
  });

  it('should make the actions that need GitHub unavailable with the reason, and keep Mark as unread and Bookmark usable, when offline', async () => {
    const user = userEvent.setup();
    const command = vi.fn(() => ({ threads: [], removedThreadIds: [] }));
    installTauriMocks({ mark_done: command, mark_read: command, mark_unread: command, set_bookmarked: command, unsubscribe: command });
    const thread = makeThread();
    useInboxStore.setState({ threads: [thread] });
    render(<ConversationHeader thread={thread} conversation={null} unavailableReason="Unavailable offline" />);

    for (const name of ['Mark as done', 'Unsubscribe']) {
      const button = screen.getByRole('button', { name });
      await user.click(button);
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).not.toBeDisabled();
      expect(button).toHaveAccessibleDescription('Unavailable offline');
    }
    expect(command).not.toHaveBeenCalled();
    for (const name of ['Mark as unread', 'Bookmark']) {
      expect(screen.getByRole('button', { name })).not.toHaveAttribute('aria-disabled', 'true');
    }
    await user.click(screen.getByRole('button', { name: 'Bookmark' }));
    await vi.waitFor(() => expect(command).toHaveBeenCalledOnce());
  });

  it('should offer the thread link to copy when opening on GitHub fails, even offline', async () => {
    const user = userEvent.setup();
    installTauriMocks({ open_on_github: () => Promise.reject('no browser'), thread_link: () => 'https://github.com/acme/frontend/issues/7' });
    render(<ConversationHeader thread={makeThread()} conversation={null} unavailableReason="Unavailable offline" />);

    await user.click(screen.getByRole('button', { name: 'Open on GitHub' }));

    await vi.waitFor(() => expect(useViewStore.getState().linkFailure).toEqual({ address: 'https://github.com/acme/frontend/issues/7' }));
  });

  it('should open the item on GitHub when an event item opened the panel', async () => {
    const user = userEvent.setup();
    const openOnGithub = vi.fn();
    installTauriMocks({ open_on_github: openOnGithub });
    const attention: ThreadAttention = { category: 'mention', events: [], latestEventAt: '2026-06-01T10:00:00Z', unread: true };
    render(<ConversationHeader thread={makeThread()} attention={attention} conversation={null} unavailableReason={null} />);

    await user.click(screen.getByRole('button', { name: 'Open on GitHub' }));

    expect(openOnGithub).toHaveBeenCalledWith({ threadId: 't1', target: { kind: 'item', category: 'mention' } });
  });
});
