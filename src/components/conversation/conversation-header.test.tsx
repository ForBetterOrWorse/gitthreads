import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useInboxStore } from '../../store/inbox-store';
import { usePreferencesStore } from '../../store/preferences-store';
import { useSyncStore } from '../../store/sync-store';
import { useViewStore } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import type { ThreadAttention } from '../../ipc/bindings/ThreadAttention';
import { makeConversation, makeThread } from './conversation-fixtures';
import { ConversationHeader } from './conversation-header';

describe('ConversationHeader', () => {
  beforeEach(() => {
    usePreferencesStore.setState({ singleKeyShortcuts: false });
    useInboxStore.setState({ threads: [], pending: new Map() });
    useViewStore.setState({ failure: null, openId: null, selection: new Set() });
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

  it.each([
    { change: 'a pull request marked as draft', kind: 'pullRequest', saved: 'open', isDraft: true, label: 'Draft' },
    { change: 'a pull request marked ready for review', kind: 'pullRequest', saved: 'draft', isDraft: false, label: 'Open' },
    { change: 'an issue marked as draft', kind: 'issue', saved: 'open', isDraft: true, label: 'Draft' },
    { change: 'an issue taken out of draft', kind: 'issue', saved: 'draft', isDraft: false, label: 'Open' },
  ] as const)('should label $change as $label while the saved conversation is older', ({ kind, saved, isDraft, label }) => {
    render(<ConversationHeader thread={makeThread({ subjectState: 'open', isDraft })} conversation={makeConversation({ kind, state: saved })} unavailableReason={null} />);

    expect(within(screen.getByRole('banner')).getByText(label)).toBeInTheDocument();
  });

  it('should show the title with its number and the repository before the conversation loads', () => {
    render(<ConversationHeader thread={makeThread()} conversation={null} unavailableReason={null} />);

    expect(screen.getByRole('heading', { name: 'Fix the flaky test #42' })).toBeInTheDocument();
    expect(screen.getByRole('banner')).toHaveTextContent('acme/frontend');
    expect(screen.queryByText('Open')).not.toBeInTheDocument();
  });

  it('should omit the number when the thread has none', () => {
    render(<ConversationHeader thread={makeThread({ number: null })} conversation={null} unavailableReason={null} />);

    expect(screen.getByRole('heading', { name: 'Fix the flaky test' })).toBeInTheDocument();
  });

  it('should offer no marking or subscription action on a Done bookmarked thread', () => {
    render(<ConversationHeader thread={makeThread({ isDone: true, bookmarked: true })} conversation={null} unavailableReason={null} />);

    expect(screen.getByRole('button', { name: 'Remove bookmark' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Mark as done' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Unsubscribe' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'More actions' })).not.toBeInTheDocument();
  });

  it('should offer Subscribe instead of Unsubscribe on an unsubscribed thread and run it', async () => {
    const user = userEvent.setup();
    const subscribe = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
    installTauriMocks({ subscribe });
    const thread = makeThread({ unsubscribed: true });
    useInboxStore.setState({ threads: [thread] });
    render(<ConversationHeader thread={thread} conversation={null} unavailableReason={null} />);

    await user.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.queryByRole('menuitem', { name: /^Unsubscribe/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('menuitem', { name: /^Subscribe/ }));

    await vi.waitFor(() => expect(subscribe).toHaveBeenCalledWith({ ids: ['t1'] }));
  });

  it('should make the actions that need GitHub unavailable with the reason, and keep Mark as unread and Bookmark usable, when offline', async () => {
    const user = userEvent.setup();
    const command = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
    installTauriMocks({ mark_done: command, mark_read: command, mark_unread: command, set_bookmarked: command, unsubscribe: command });
    const thread = makeThread();
    useInboxStore.setState({ threads: [thread] });
    render(<ConversationHeader thread={thread} conversation={null} unavailableReason="Unavailable offline" />);

    const done = screen.getByRole('button', { name: 'Mark as done' });
    await user.click(done);
    expect(done).toHaveAttribute('aria-disabled', 'true');
    expect(done).not.toBeDisabled();
    expect(done).toHaveAccessibleDescription('Unavailable offline');
    expect(screen.getByRole('button', { name: 'Mark as unread' })).not.toHaveAttribute('aria-disabled', 'true');

    await user.click(screen.getByRole('button', { name: 'More actions' }));
    const unsubscribe = screen.getByRole('menuitem', { name: /^Unsubscribe/ });
    await user.click(unsubscribe);
    expect(unsubscribe).toHaveTextContent('Unavailable offline');
    expect(command).not.toHaveBeenCalled();
    await user.click(screen.getByRole('menuitem', { name: /^Bookmark/ }));
    await vi.waitFor(() => expect(command).toHaveBeenCalledOnce());
  });

  it('should open the item on GitHub when an event item opened the panel', async () => {
    const user = userEvent.setup();
    const openOnGithub = vi.fn();
    installTauriMocks({ open_on_github: openOnGithub });
    const attention: ThreadAttention = { category: 'mention', events: [], latestEventAt: '2026-06-01T10:00:00Z', unread: true, teams: [] };
    const thread = makeThread();
    useInboxStore.setState({ threads: [thread] });
    render(<ConversationHeader thread={thread} attention={attention} conversation={null} unavailableReason={null} />);

    await user.click(screen.getByRole('button', { name: 'Open on GitHub' }));

    expect(openOnGithub).toHaveBeenCalledWith({ threadId: 't1', target: { kind: 'item', category: 'mention' } });
  });
});
