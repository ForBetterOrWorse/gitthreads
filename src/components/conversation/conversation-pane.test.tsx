import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation } from '../../ipc/bindings/Conversation';
import type { ConversationEntry } from '../../ipc/bindings/ConversationEntry';
import type { ConversationError } from '../../ipc/bindings/ConversationError';
import type { SyncStatus } from '../../ipc/bindings/SyncStatus';
import type { Thread } from '../../ipc/bindings/Thread';
import { useInboxStore } from '../../store/inbox-store';
import { useSessionStore } from '../../store/session-store';
import { useSyncStore } from '../../store/sync-store';
import { useViewStore } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { formatTime } from '../app-shell/format-time';
import { setAnnouncer } from '../live-region/announce';
import { makeCiRun, makeConversation, makeThread } from './conversation-fixtures';
import type { PullRequestChecks } from '../../ipc/bindings/PullRequestChecks';
import { ConversationPane } from './conversation-pane';

const idle: SyncStatus = { state: 'idle', lastUpdatedAt: '2026-06-01T12:00:00Z' };
const offline: SyncStatus = { state: 'offline', lastUpdatedAt: '2026-06-01T12:00:00Z' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function comment(id: string, createdAt: string, text: string): ConversationEntry {
  return { type: 'comment', id, author: null, createdAt, bodyHtml: `<p>${text}</p>`, reviewState: null, onBehalfOf: [], path: null, diffHunk: null, previousReviewState: null, minimized: null, truncated: false, children: [] };
}

function open(threads: Thread[], id: string | null = threads[0]?.id ?? null) {
  useInboxStore.setState({ threads, pending: new Map() });
  useViewStore.setState({ openId: id });
}

describe('ConversationPane', () => {
  beforeEach(() => {
    useInboxStore.setState({ threads: [], incoming: null, pending: new Map() });
    useViewStore.setState({ nav: { kind: 'bookmarked' }, scope: 'view', query: '', openId: null, selection: new Set(), failure: null, linkFailure: null, dividerSince: null });
    useSyncStore.setState({ syncStatus: idle });
    useSessionStore.setState({ session: null });
  });

  it('should show the empty state when nothing is open', () => {
    render(<ConversationPane />);

    expect(screen.getByRole('heading', { name: 'Select a thread to read it' })).toBeInTheDocument();
  });

  it('should ask to select an item when nothing is open in a Need attention view', () => {
    useViewStore.setState({ nav: { kind: 'attention' } });
    render(<ConversationPane />);

    expect(screen.getByRole('heading', { name: 'Select an item to read it' })).toBeInTheDocument();
  });

  it('should show the link failure banner when nothing is open', async () => {
    render(<ConversationPane />);

    act(() => useViewStore.getState().setLinkFailure({ address: 'https://github.com/acme/frontend/issues/7' }));

    expect(await screen.findByRole('region', { name: "Couldn't open the link." })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Select a thread to read it' })).toBeInTheDocument();
  });

  it('should show the link failure banner above the header of the open thread', async () => {
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => new Promise<Conversation>(() => undefined) });
    open([makeThread()]);
    render(<ConversationPane />);

    act(() => useViewStore.getState().setLinkFailure({ address: 'https://github.com/acme/frontend/issues/42' }));

    const banner = await screen.findByRole('region', { name: "Couldn't open the link." });
    const heading = screen.getByRole('heading', { name: 'Fix the flaky test #42' });
    expect(banner.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('should show the header and a loading skeleton while no cache exists', () => {
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => new Promise<Conversation>(() => undefined) });
    open([makeThread()]);
    render(<ConversationPane />);

    expect(screen.getByRole('heading', { name: 'Fix the flaky test #42' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Loading conversation');
  });

  it('should show the cached conversation with no indicator, then replace it with the fetched one', async () => {
    const fetched = deferred<Conversation>();
    installTauriMocks({ get_cached_conversation: () => makeConversation({ state: 'open' }), fetch_conversation: () => fetched.promise });
    open([makeThread()]);
    render(<ConversationPane />);

    expect(await screen.findByText('Open')).toBeInTheDocument();
    expect(screen.queryByText('Loading conversation')).not.toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    await act(async () => fetched.resolve(makeConversation({ state: 'merged' })));

    expect(screen.getByText('Merged')).toBeInTheDocument();
    expect(screen.queryByText('Open')).not.toBeInTheDocument();
  });

  it('should replace a delayed cached conversation with the fetched conversation', async () => {
    const cached = deferred<Conversation | null>();
    installTauriMocks({ get_cached_conversation: () => cached.promise, fetch_conversation: () => makeConversation({ state: 'merged' }) });
    open([makeThread()]);
    render(<ConversationPane />);

    expect(screen.getByRole('status')).toHaveTextContent('Loading conversation');
    await act(async () => cached.resolve(makeConversation({ state: 'open' })));
    expect(await screen.findByText('Merged')).toBeInTheDocument();
    expect(screen.queryByText('Open')).not.toBeInTheDocument();
  });

  it('should keep the cached conversation when revalidation fails', async () => {
    installTauriMocks({ get_cached_conversation: () => makeConversation(), fetch_conversation: () => Promise.reject({ kind: 'other', message: 'boom' } satisfies ConversationError) });
    open([makeThread()]);
    render(<ConversationPane />);

    expect(await screen.findByText('Open')).toBeInTheDocument();
    await act(async () => undefined);
    expect(screen.queryByText("Couldn't load this conversation.")).not.toBeInTheDocument();
  });

  it.each([
    { error: { kind: 'notFound' } satisfies ConversationError, authMethod: 'pat' as const, reason: 'It may have been deleted or you lost access.' },
    {
      error: { kind: 'forbidden' } satisfies ConversationError,
      authMethod: 'pat' as const,
      reason: 'GitHub denied access to this conversation. Check that your token can read this repository, or ask an owner of the repository or its organization for access.',
    },
    { error: { kind: 'forbidden' } satisfies ConversationError, authMethod: 'oauth' as const, reason: 'GitHub denied access to this conversation. Ask an owner of the repository or its organization for access.' },
    { error: { kind: 'other', message: 'Something went wrong.' } satisfies ConversationError, authMethod: 'pat' as const, reason: 'Something went wrong.' },
  ])('should show the reason for a $error.kind error with a $authMethod sign-in', async ({ error, authMethod, reason }) => {
    useSessionStore.setState({ session: { status: 'signedIn', account: null, authMethod, tokenExpiresAt: null, mockMode: true } });
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => Promise.reject(error) });
    open([makeThread()]);
    render(<ConversationPane />);

    expect(await screen.findByText("Couldn't load this conversation.")).toBeInTheDocument();
    expect(screen.getByText(reason)).toBeInTheDocument();
  });

  it('should announce the load error with the same text the banner shows', async () => {
    const messages: string[] = [];
    setAnnouncer((message) => messages.push(message));
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => Promise.reject({ kind: 'other', message: 'GitHub returned 500' } satisfies ConversationError) });
    open([makeThread()]);
    render(<ConversationPane />);

    await vi.waitFor(() => expect(messages).toContain("Couldn't load this conversation. GitHub returned 500"));
    setAnnouncer(null);
  });

  it('should refetch when Try again is chosen', async () => {
    const user = userEvent.setup();
    const fetchConversation = vi
      .fn<() => Promise<Conversation>>()
      .mockRejectedValueOnce({ kind: 'other', message: 'boom' })
      .mockResolvedValue(makeConversation({ state: 'closed' }));
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetchConversation });
    open([makeThread()]);
    render(<ConversationPane />);

    await user.click((await screen.findAllByRole('button', { name: 'Try again' }))[0]);

    expect(await screen.findByText('Closed')).toBeInTheDocument();
    expect(fetchConversation).toHaveBeenCalledTimes(2);
  });

  describe('after a rate limit', () => {
    const NOW = '2026-11-23T15:00:00Z';
    const rateLimited = (resumeAt: string): ConversationError => ({ kind: 'rateLimited', resumeAt });
    const minutesFromNow = (minutes: number) => new Date(Date.parse(NOW) + minutes * 60_000).toISOString();

    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(NOW) });
    });

    afterEach(() => {
      vi.useRealTimers();
      setAnnouncer(null);
    });

    it('should retry on its own at the later of GitHub time and the one-minute floor, and offer to stop', async () => {
      const fetchConversation = vi
        .fn<() => Promise<Conversation>>()
        .mockRejectedValueOnce(rateLimited('2026-11-23T15:00:30Z'))
        .mockResolvedValue(makeConversation({ state: 'closed' }));
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetchConversation });
      open([makeThread()]);
      render(<ConversationPane />);

      expect(await screen.findByText(`GitHub rate limit reached. GitThreads will try again at ${formatTime(minutesFromNow(1))}.`)).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: 'Stop retrying' }).length).toBeGreaterThan(0);
      await act(() => vi.advanceTimersByTimeAsync(59_000));
      expect(fetchConversation).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(2_000));

      expect(await screen.findByText('Closed')).toBeInTheDocument();
      expect(fetchConversation).toHaveBeenCalledTimes(2);
    });

    it('should hand the retry to the reader after three automatic retries, waiting 1, 2, then 4 minutes', async () => {
      const fetchConversation = vi.fn<() => Promise<Conversation>>().mockImplementation(() => Promise.reject(rateLimited(new Date(Date.now()).toISOString())));
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetchConversation });
      open([makeThread()]);
      render(<ConversationPane />);

      await screen.findByText(/GitThreads will try again at/);
      for (const [minutes, calls] of [
        [1, 2],
        [2, 3],
        [4, 4],
      ]) {
        await act(() => vi.advanceTimersByTimeAsync(minutes * 60_000 + 1_000));
        expect(fetchConversation).toHaveBeenCalledTimes(calls);
      }

      expect(await screen.findByText(/^GitHub rate limit reached\. Try again after /)).toBeInTheDocument();
      expect(screen.getAllByRole('button', { name: 'Try again' }).length).toBeGreaterThan(0);
      await act(() => vi.advanceTimersByTimeAsync(60 * 60_000));
      expect(fetchConversation).toHaveBeenCalledTimes(4);
    });

    it('should stop retrying when asked, show the reader retry line, and announce it', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const messages: string[] = [];
      setAnnouncer((message) => messages.push(message));
      const fetchConversation = vi.fn<() => Promise<Conversation>>().mockRejectedValue(rateLimited(minutesFromNow(5)));
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetchConversation });
      open([makeThread()]);
      render(<ConversationPane />);

      await user.click((await screen.findAllByRole('button', { name: 'Stop retrying' }))[0]);

      const readerLine = `GitHub rate limit reached. Try again after ${formatTime(minutesFromNow(5))}.`;
      expect(screen.getByText(readerLine)).toBeInTheDocument();
      expect(messages[messages.length - 1]).toBe(`Couldn't load this conversation. ${readerLine}`);
      await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
      expect(fetchConversation).toHaveBeenCalledTimes(1);
    });
  });

  it('should revalidate the open conversation when a sync moves its updatedAt', async () => {
    const fetchConversation = vi
      .fn<() => Promise<Conversation>>()
      .mockResolvedValueOnce(makeConversation({ state: 'open' }))
      .mockResolvedValue(makeConversation({ state: 'closed' }));
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetchConversation });
    const thread = makeThread({ unread: false });
    open([thread]);
    render(<ConversationPane />);
    expect(await screen.findByText('Open')).toBeInTheDocument();

    act(() => useInboxStore.setState({ threads: [{ ...thread, updatedAt: '2030-01-01T00:00:00Z' }] }));

    expect(await screen.findByText('Closed')).toBeInTheDocument();
    expect(fetchConversation).toHaveBeenCalledTimes(2);
  });

  it('should explain that the conversation is not loaded when offline and uncached, then load it when back online', async () => {
    const fetchConversation = vi
      .fn<() => Promise<Conversation>>()
      .mockRejectedValueOnce({ kind: 'offline' })
      .mockResolvedValue(makeConversation({ state: 'merged' }));
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetchConversation });
    useSyncStore.setState({ syncStatus: offline });
    open([makeThread()]);
    render(<ConversationPane />);

    expect(await screen.findByRole('heading', { name: "This conversation hasn't been loaded yet" })).toBeInTheDocument();
    expect(screen.getByText("It'll load when you're back online.")).toBeInTheDocument();
    act(() => useSyncStore.setState({ syncStatus: idle }));

    expect(await screen.findByText('Merged')).toBeInTheDocument();
    expect(fetchConversation).toHaveBeenCalledTimes(2);
  });

  it('should not refetch in a loop when GitHub reports offline but the sync status does not', async () => {
    const fetchConversation = vi.fn<() => Promise<Conversation>>().mockRejectedValue({ kind: 'offline' });
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetchConversation });
    open([makeThread()]);
    render(<ConversationPane />);

    await screen.findByText(/hasn't been loaded yet/);
    await act(async () => undefined);

    expect(fetchConversation).toHaveBeenCalledOnce();
  });

  it('should offer to open a thread with no conversation on GitHub from the pane and the header', async () => {
    const user = userEvent.setup();
    const openOnGithub = vi.fn();
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ kind: 'none', state: null }), open_on_github: openOnGithub });
    open([makeThread({ subjectType: 'WorkflowRun' })]);
    render(<ConversationPane />);

    expect(await screen.findByRole('heading', { name: "Details for this notification aren't available" })).toBeInTheDocument();
    const buttons = screen.getAllByRole('button', { name: 'Open on GitHub' });
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      await user.click(button);
    }

    expect(openOnGithub).toHaveBeenCalledTimes(2);
    expect(openOnGithub).toHaveBeenCalledWith({ threadId: 't1', target: { kind: 'thread', newSince: null } });
  });

  it('should show only the loader while a CI conversation loads, then the run view', async () => {
    const fetched = deferred<Conversation>();
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => fetched.promise });
    open([makeThread({ subjectType: 'CheckSuite' })]);
    render(<ConversationPane />);

    expect(screen.getByRole('status')).toHaveTextContent('Loading conversation');
    expect(screen.queryByRole('heading', { name: "Details for this notification aren't available" })).not.toBeInTheDocument();
    expect(screen.queryByText("Details for this notification aren't available.")).not.toBeInTheDocument();

    await act(async () => fetched.resolve(makeConversation({ kind: 'ciRun', state: null, ciRun: makeCiRun() })));

    expect(await screen.findByText("Details for this notification aren't available.")).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('should disable the header actions with the offline tooltip when offline', async () => {
    installTauriMocks({ get_cached_conversation: () => makeConversation(), fetch_conversation: () => makeConversation() });
    useSyncStore.setState({ syncStatus: offline });
    open([makeThread()]);
    render(<ConversationPane />);

    const done = await screen.findByRole('button', { name: 'Mark as done' });
    expect(done).toHaveAttribute('aria-disabled', 'true');
    expect(done).toHaveAccessibleDescription('Unavailable offline');
  });

  it.each([{ strict: false }, { strict: true }])('should mark an unread thread read exactly once per open (strict mode: $strict)', async ({ strict }) => {
    const markRead = vi.fn(() => ({ threads: [], removedThreadIds: [] }));
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation(), mark_read: markRead });
    open([makeThread({ unread: true })]);
    const pane = <ConversationPane />;
    render(strict ? <StrictMode>{pane}</StrictMode> : pane);
    await screen.findByText('Open');

    expect(markRead).toHaveBeenCalledTimes(1);
    expect(markRead).toHaveBeenCalledWith({ ids: ['t1'] });
  });

  describe('an attention item', () => {
    const mentionItem = { category: 'mention' as const, events: [{ id: 'm1', createdAt: '2026-06-01T02:00:00Z' }], latestEventAt: '2026-06-01T02:00:00Z', unread: true };
    const items = [comment('post', '2026-06-01T01:00:00Z', 'Opening post'), comment('m1', '2026-06-01T02:00:00Z', 'Hey @me'), comment('c2', '2026-06-01T03:00:00Z', 'Later reply')];

    it('should show only its events with the prompt above them', async () => {
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ items }), set_attention_read: () => ({ threads: [], removedThreadIds: [] }) });
      open([makeThread({ attention: [mentionItem] })], 't1:mention');
      render(<ConversationPane />);

      expect(await screen.findByText('Hey @me')).toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Showing comments that mention you' })).toBeInTheDocument();
      expect(screen.getByText('Other activity in this thread is collapsed.')).toBeInTheDocument();
      expect(screen.queryByText('Opening post')).not.toBeInTheDocument();
      expect(screen.queryByText('Later reply')).not.toBeInTheDocument();
      expect(screen.getAllByText('1 hidden item')).toHaveLength(2);
    });

    it.each([{ strict: false }, { strict: true }])('should mark only its events read once per open and leave the thread unread (strict mode: $strict)', async ({ strict }) => {
      const setRead = vi.fn(() => ({ threads: [], removedThreadIds: [] }));
      const markRead = vi.fn(() => ({ threads: [], removedThreadIds: [] }));
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ items }), set_attention_read: setRead, mark_read: markRead });
      open([makeThread({ unread: true, attention: [mentionItem] })], 't1:mention');
      const pane = <ConversationPane />;
      render(strict ? <StrictMode>{pane}</StrictMode> : pane);
      await screen.findByText('Hey @me');

      expect(setRead.mock.calls).toEqual([[{ threadId: 't1', category: 'mention', read: true, eventIds: ['m1'] }]]);
      expect(markRead).not.toHaveBeenCalled();
    });

    it('should expand the whole thread in place on Show all, mark the thread read, and collapse again on Show less', async () => {
      const user = userEvent.setup();
      const messages: string[] = [];
      setAnnouncer((message) => messages.push(message));
      const markRead = vi.fn(() => ({ threads: [], removedThreadIds: [] }));
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ items }), set_attention_read: () => ({ threads: [], removedThreadIds: [] }), mark_read: markRead });
      open([makeThread({ unread: true, attention: [mentionItem] })], 't1:mention');
      render(<ConversationPane />);

      await user.click(await screen.findByRole('button', { name: 'Show all' }));

      expect(useViewStore.getState().openId).toBe('t1:mention');
      expect(screen.getByRole('heading', { name: 'Showing all activity in this thread' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Show less' })).toHaveFocus();
      expect(screen.getByText('Opening post')).toBeInTheDocument();
      expect(screen.getByText('Later reply')).toBeInTheDocument();
      expect(markRead).toHaveBeenCalledWith({ ids: ['t1'] });

      await user.click(screen.getByRole('button', { name: 'Show less' }));

      expect(screen.getByRole('heading', { name: 'Showing comments that mention you' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Show all' })).toHaveFocus();
      expect(screen.queryByText('Opening post')).not.toBeInTheDocument();
      expect(screen.getByText('Hey @me')).toBeInTheDocument();
      expect(messages).toEqual(['Showing all activity in this thread', 'Showing comments that mention you']);
      setAnnouncer(null);
    });

    it('should offer Show less and mark the thread read once Load more expands the last hidden run', async () => {
      const user = userEvent.setup();
      const markRead = vi.fn(() => ({ threads: [], removedThreadIds: [] }));
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ items }), set_attention_read: () => ({ threads: [], removedThreadIds: [] }), mark_read: markRead });
      open([makeThread({ unread: true, attention: [mentionItem] })], 't1:mention');
      render(<ConversationPane />);

      await user.click((await screen.findAllByRole('button', { name: 'Load more' }))[0]);
      expect(screen.getByRole('button', { name: 'Show all' })).toBeInTheDocument();
      expect(markRead).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'Load more' }));

      expect(screen.getByRole('button', { name: 'Show less' })).toBeInTheDocument();
      expect(markRead).toHaveBeenCalledWith({ ids: ['t1'] });
    });

    it('should show only its events again when the item is opened again', async () => {
      const user = userEvent.setup();
      installTauriMocks({
        get_cached_conversation: () => makeConversation({ items }),
        fetch_conversation: () => makeConversation({ items }),
        set_attention_read: () => ({ threads: [], removedThreadIds: [] }),
        mark_read: () => ({ threads: [], removedThreadIds: [] }),
      });
      open([makeThread({ attention: [mentionItem] }), makeThread({ id: 't2' })], 't1:mention');
      render(<ConversationPane />);
      await user.click(await screen.findByRole('button', { name: 'Show all' }));

      act(() => useViewStore.setState({ openId: 't2' }));
      act(() => useViewStore.setState({ openId: 't1:mention' }));

      expect(await screen.findByRole('button', { name: 'Show all' })).toBeInTheDocument();
      expect(screen.queryByText('Opening post')).not.toBeInTheDocument();
    });

    it('should mark the thread read on open when its events are the whole thread', async () => {
      const markRead = vi.fn(() => ({ threads: [], removedThreadIds: [] }));
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ items: [items[1]] }), set_attention_read: () => ({ threads: [], removedThreadIds: [] }), mark_read: markRead });
      open([makeThread({ unread: true, attention: [mentionItem] })], 't1:mention');
      render(<ConversationPane />);

      expect(await screen.findByText('This thread has no other activity.')).toBeInTheDocument();
      expect(markRead).toHaveBeenCalledWith({ ids: ['t1'] });
    });

    it('should offer Mark thread as done only once the whole thread shows, and mark the thread done and close the item on it', async () => {
      const user = userEvent.setup();
      const markDone = vi.fn(() => ({ threads: [], removedThreadIds: [] }));
      installTauriMocks({
        get_cached_conversation: () => null,
        fetch_conversation: () => makeConversation({ items }),
        set_attention_read: () => ({ threads: [], removedThreadIds: [] }),
        mark_read: () => ({ threads: [], removedThreadIds: [] }),
        mark_done: markDone,
      });
      open([makeThread({ attention: [mentionItem] })], 't1:mention');
      render(<ConversationPane />);
      await user.click(await screen.findByRole('button', { name: 'Show all' }));
      expect(screen.getByRole('button', { name: 'Mark thread as done' })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Show less' }));
      expect(screen.queryByRole('button', { name: 'Mark thread as done' })).not.toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: 'Show all' }));
      await user.click(screen.getByRole('button', { name: 'Mark thread as done' }));

      await vi.waitFor(() => expect(markDone).toHaveBeenCalledWith({ ids: ['t1'] }));
      expect(useViewStore.getState().openId).toBeNull();
    });

    it('should leave Mark thread as done unavailable offline', async () => {
      const user = userEvent.setup();
      const markDone = vi.fn(() => ({ threads: [], removedThreadIds: [] }));
      const whole = makeConversation({ items: [items[1]] });
      installTauriMocks({ get_cached_conversation: () => whole, fetch_conversation: () => whole, mark_done: markDone });
      useSyncStore.setState({ syncStatus: offline });
      open([makeThread({ attention: [mentionItem] })], 't1:mention');
      render(<ConversationPane />);

      const done = await screen.findByRole('button', { name: 'Mark thread as done' });
      await user.click(done);

      expect(done).toHaveAttribute('aria-disabled', 'true');
      expect(markDone).not.toHaveBeenCalled();
      expect(useViewStore.getState().openId).toBe('t1:mention');
    });

    it('should not mark the thread read on Show all while the thread has new updates', async () => {
      const user = userEvent.setup();
      const markRead = vi.fn(() => ({ threads: [], removedThreadIds: [] }));
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ items }), set_attention_read: () => ({ threads: [], removedThreadIds: [] }), mark_read: markRead });
      useInboxStore.setState({ incoming: [makeThread({ unread: true, updatedAt: '2026-06-02T12:00:00Z', attention: [mentionItem] })] });
      open([makeThread({ unread: true, attention: [mentionItem] })], 't1:mention');
      render(<ConversationPane />);

      await user.click(await screen.findByRole('button', { name: 'Show all' }));

      expect(screen.getByText('Later reply')).toBeInTheDocument();
      expect(markRead).not.toHaveBeenCalled();
    });

    it('should show the whole conversation and mark the thread read for an item whose events only the notification shows', async () => {
      const markRead = vi.fn(() => ({ threads: [], removedThreadIds: [] }));
      const commitMention = { ...mentionItem, events: [{ id: 'notification:2026-06-01T02:00:00Z', createdAt: '2026-06-01T02:00:00Z' }] };
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ items }), mark_read: markRead });
      open([makeThread({ subjectType: 'Commit', unread: true, attention: [commitMention] })], 't1:mention');
      render(<ConversationPane />);

      expect(await screen.findByText('Opening post')).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Showing comments that mention you' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Show all' })).not.toBeInTheDocument();
      expect(markRead).toHaveBeenCalledWith({ ids: ['t1'] });
    });

    it('should show the whole conversation and mark the thread read for a whole-thread item', async () => {
      const markRead = vi.fn(() => ({ threads: [], removedThreadIds: [] }));
      const approval = { ...mentionItem, category: 'approval-requested' as const };
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ items }), mark_read: markRead });
      open([makeThread({ unread: true, attention: [approval] })], 't1:approval-requested');
      render(<ConversationPane />);

      expect(await screen.findByText('Opening post')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Show all' })).not.toBeInTheDocument();
      expect(markRead).toHaveBeenCalledWith({ ids: ['t1'] });
    });

    it('should mark the thread read for an unread whole-thread item even when GitHub reports the thread read', async () => {
      const markRead = vi.fn(() => ({ threads: [], removedThreadIds: [] }));
      const security = { ...mentionItem, category: 'security-alert' as const };
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ items }), mark_read: markRead });
      open([makeThread({ unread: false, attention: [security] })], 't1:security-alert');
      render(<ConversationPane />);
      await screen.findByText('Opening post');

      expect(markRead).toHaveBeenCalledWith({ ids: ['t1'] });
    });
  });

  it('should mark an unread thread read on open without announcing it', async () => {
    const messages: string[] = [];
    setAnnouncer((message) => messages.push(message));
    const markRead = vi.fn(() => ({ threads: [makeThread({ unread: false })], removedThreadIds: [] }));
    const getInbox = vi.fn(() => ({ threads: [], sync: idle }));
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation(), mark_read: markRead, get_inbox: getInbox });
    open([makeThread({ unread: true })]);
    render(<ConversationPane />);
    await screen.findByText('Open');

    await vi.waitFor(() => expect(useInboxStore.getState().threads[0].unread).toBe(false));
    expect(getInbox).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(useInboxStore.getState().pending.size).toBe(0));

    expect(markRead).toHaveBeenCalledTimes(1);
    expect(messages).toEqual([]);
    setAnnouncer(null);
  });

  it('should announce marking the open thread read from its header', async () => {
    const user = userEvent.setup();
    const messages: string[] = [];
    setAnnouncer((message) => messages.push(message));
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation(), mark_read: () => ({ threads: [], removedThreadIds: [] }), get_inbox: () => ({ threads: [makeThread({ unread: false })], sync: idle }) });
    open([makeThread({ unread: false })]);
    render(<ConversationPane />);
    await screen.findByText('Open');
    act(() => useInboxStore.setState({ threads: [makeThread({ unread: true })] }));

    await user.click(await screen.findByRole('button', { name: 'Mark as read' }));

    await vi.waitFor(() => expect(messages).toEqual(['Marked as read: Fix the flaky test']));
    setAnnouncer(null);
  });

  it.each([
    { name: 'a read thread', thread: makeThread({ unread: false }) },
    { name: 'a Done thread', thread: makeThread({ unread: true, isDone: true, bookmarked: true }) },
  ])('should not mark $name read when it opens', async ({ thread }) => {
    const markRead = vi.fn(() => ({ threads: [], removedThreadIds: [] }));
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation(), mark_read: markRead });
    open([thread]);
    render(
      <StrictMode>
        <ConversationPane />
      </StrictMode>
    );
    await screen.findByText('Open');

    expect(markRead).not.toHaveBeenCalled();
  });

  it('should keep the new activity divider after the thread is marked read', async () => {
    const conversation = makeConversation({ items: [comment('c0', '2026-05-30T12:00:00Z', 'Seen'), comment('c1', '2026-06-02T12:00:00Z', 'Fresh')] });
    const markRead = vi.fn(() => {
      useInboxStore.setState({ threads: [makeThread({ unread: false, newSince: '2026-06-03T00:00:00Z' })] });
      return { threads: [], removedThreadIds: [] };
    });
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => conversation, mark_read: markRead });
    open([makeThread({ unread: true, newSince: '2026-06-01T12:00:00Z' })]);
    render(<ConversationPane />);

    expect(await screen.findByText('Fresh')).toBeInTheDocument();
    await vi.waitFor(() => expect(markRead).toHaveBeenCalled());
    expect(screen.getByRole('separator', { name: 'New since you last read' })).toBeInTheDocument();
  });

  it('should open GitHub at the captured anchor after the thread is marked read', async () => {
    const user = userEvent.setup();
    const conversation = makeConversation({ items: [comment('c0', '2026-05-30T12:00:00Z', 'Seen'), comment('c1', '2026-06-02T12:00:00Z', 'Fresh')] });
    const markRead = vi.fn(() => {
      useInboxStore.setState({ threads: [makeThread({ unread: false, newSince: null })] });
      return { threads: [], removedThreadIds: [] };
    });
    const openOnGithub = vi.fn();
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => conversation, mark_read: markRead, open_on_github: openOnGithub });
    open([makeThread({ unread: true, newSince: '2026-06-01T12:00:00Z' })]);
    render(<ConversationPane />);

    expect(await screen.findByText('Fresh')).toBeInTheDocument();
    await vi.waitFor(() => expect(markRead).toHaveBeenCalled());
    await user.click(screen.getByRole('button', { name: 'Open on GitHub' }));

    expect(openOnGithub).toHaveBeenCalledWith({ threadId: makeThread().id, target: { kind: 'thread', newSince: '2026-06-01T12:00:00Z' } });
  });

  describe('with new updates held', () => {
    const conversation = makeConversation({ items: [comment('c0', '2026-05-30T12:00:00Z', 'Seen'), comment('c1', '2026-06-02T12:00:00Z', 'Fresh')] });
    const loaded = makeThread({ unread: true, updatedAt: '2026-06-02T12:00:00Z', newSince: '2026-06-01T12:00:00Z' });

    it('should leave an unread thread unread on open and mark it read once Load brings in the activity', async () => {
      const user = userEvent.setup();
      const markRead = vi.fn(() => ({ threads: [], removedThreadIds: [] }));
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => conversation, mark_read: markRead });
      useInboxStore.setState({ incoming: [loaded] });
      open([makeThread({ unread: true })]);
      render(
        <StrictMode>
          <ConversationPane />
        </StrictMode>
      );

      await user.click((await screen.findAllByRole('button', { name: 'Load' }))[0]);

      await vi.waitFor(() => expect(markRead).toHaveBeenCalledWith({ ids: ['t1'] }));
      expect(markRead).toHaveBeenCalledTimes(1);
      expect(useViewStore.getState().openId).toBe('t1');
      expect(useInboxStore.getState().incoming).toBeNull();
    });

    it('should not mark the thread read before Load', async () => {
      const markRead = vi.fn(() => ({ threads: [], removedThreadIds: [] }));
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => conversation, mark_read: markRead });
      useInboxStore.setState({ incoming: [loaded] });
      open([makeThread({ unread: true })]);
      render(<ConversationPane />);

      expect(await screen.findByText('Fresh')).toBeInTheDocument();
      expect(screen.getByRole('region', { name: 'This thread has new updates' })).toBeInTheDocument();
      expect(markRead).not.toHaveBeenCalled();
      expect(useInboxStore.getState().threads[0].unread).toBe(true);
    });

    it('should mark the open thread read again when Load brings in activity that arrived while it was open', async () => {
      const user = userEvent.setup();
      const markRead = vi.fn(() => ({ threads: [makeThread({ unread: false })], removedThreadIds: [] }));
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => conversation, mark_read: markRead });
      open([makeThread({ unread: true })]);
      render(<ConversationPane />);
      await vi.waitFor(() => expect(useInboxStore.getState().threads[0].unread).toBe(false));

      act(() => useInboxStore.setState({ incoming: [loaded] }));
      await user.click((await screen.findAllByRole('button', { name: 'Load' }))[0]);

      await vi.waitFor(() => expect(markRead).toHaveBeenCalledTimes(2));
    });

    it('should show the new activity divider of the loaded thread', async () => {
      const user = userEvent.setup();
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => conversation, mark_read: () => ({ threads: [], removedThreadIds: [] }) });
      useInboxStore.setState({ incoming: [loaded] });
      open([makeThread({ unread: false })]);
      render(<ConversationPane />);
      expect(await screen.findByText('Fresh')).toBeInTheDocument();
      expect(screen.queryByRole('separator', { name: 'New since you last read' })).not.toBeInTheDocument();

      await user.click(screen.getAllByRole('button', { name: 'Load' })[0]);

      expect(await screen.findByRole('separator', { name: 'New since you last read' })).toBeInTheDocument();
    });
  });

  it('should show no new activity divider in a thread that was already read', async () => {
    const conversation = makeConversation({ items: [comment('c0', '2026-05-30T12:00:00Z', 'Seen'), comment('c1', '2026-06-02T12:00:00Z', 'Fresh')] });
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => conversation });
    open([makeThread({ unread: false, newSince: '2026-06-01T12:00:00Z' })]);
    render(<ConversationPane />);

    expect(await screen.findByText('Fresh')).toBeInTheDocument();
    expect(screen.queryByRole('separator', { name: 'New since you last read' })).not.toBeInTheDocument();
  });

  it('should keep the thread open and not mark it read again when it is marked unread', async () => {
    const user = userEvent.setup();
    // Rust confirms an action with an `inbox-changed` snapshot, which these mocks stand in for.
    const setUnread = (unread: boolean) => () => {
      useInboxStore.setState({ threads: [makeThread({ unread })] });
      return { threads: [], removedThreadIds: [] };
    };
    const markRead = vi.fn(setUnread(false));
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation(), mark_read: markRead, mark_unread: setUnread(true) });
    open([makeThread({ unread: true })]);
    render(<ConversationPane />);
    await screen.findByText('Open');

    await user.click(await screen.findByRole('button', { name: 'Mark as unread' }));

    expect(await screen.findByRole('button', { name: 'Mark as read' })).toBeInTheDocument();
    expect(useViewStore.getState().openId).toBe('t1');
    expect(markRead).toHaveBeenCalledTimes(1);
  });

  it('should return to the empty state when the open thread is marked done', async () => {
    const user = userEvent.setup();
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation(), mark_done: () => ({ threads: [], removedThreadIds: [] }) });
    open([makeThread()]);
    render(<ConversationPane />);

    await user.click(await screen.findByRole('button', { name: 'Mark as done' }));

    expect(await screen.findByRole('heading', { name: 'Select a thread to read it' })).toBeInTheDocument();
  });

  it('should return to the empty state without an error when the thread left the local data mid-load', async () => {
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => Promise.reject({ kind: 'gone' }), get_inbox: () => ({ threads: [], sync: idle }) });
    open([makeThread()]);
    render(<ConversationPane />);

    expect(await screen.findByRole('heading', { name: 'Select a thread to read it' })).toBeInTheDocument();
    expect(screen.queryByText("Couldn't load this conversation.")).not.toBeInTheDocument();
  });

  it('should ignore a response for a thread that is no longer open', async () => {
    const first = deferred<Conversation>();
    installTauriMocks({
      get_cached_conversation: () => null,
      fetch_conversation: ({ threadId }) => (threadId === 'a' ? first.promise : makeConversation({ threadId: 'b', state: 'closed' })),
    });
    open([makeThread({ id: 'a', title: 'First' }), makeThread({ id: 'b', title: 'Second' })], 'a');
    render(<ConversationPane />);
    act(() => useViewStore.getState().setOpenId('b'));
    expect(await screen.findByText('Closed')).toBeInTheDocument();

    await act(async () => first.resolve(makeConversation({ threadId: 'a', state: 'merged' })));

    expect(screen.queryByText('Merged')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Second #42' })).toBeInTheDocument();
  });

  it.each([
    { org: 'acme-org', text: "acme-org hasn't approved GitThreads. Ask an owner of the organization to approve it." },
    { org: null, text: "This organization hasn't approved GitThreads. Ask an owner of the organization to approve it." },
  ])('should explain a restricted org with the "Use a token" action when org is $org', async ({ org, text }) => {
    const user = userEvent.setup();
    const onUseToken = vi.fn();
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => Promise.reject({ kind: 'restricted', org } satisfies ConversationError) });
    open([makeThread()]);
    render(<ConversationPane onUseToken={onUseToken} />);

    expect(await screen.findByText(text)).toBeInTheDocument();
    const [action] = screen.getAllByRole('button', { name: 'Use a token' });
    await user.click(action);

    expect(onUseToken).toHaveBeenCalledWith(action);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('should leave out the "Use a token" action without a handler', async () => {
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => Promise.reject({ kind: 'restricted', org: 'acme-org' } satisfies ConversationError) });
    open([makeThread()]);
    render(<ConversationPane />);

    await screen.findByText(/acme-org hasn't approved GitThreads/);

    expect(screen.queryByRole('button', { name: 'Use a token' })).not.toBeInTheDocument();
  });

  it('should load the conversation again after the sign-in switches away from a restricted org', async () => {
    const fetchConversation = vi
      .fn()
      .mockRejectedValueOnce({ kind: 'restricted', org: 'acme-org' } satisfies ConversationError)
      .mockResolvedValueOnce(makeConversation());
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetchConversation });
    useSessionStore.setState({ session: { status: 'signedIn', account: null, authMethod: 'oauth', tokenExpiresAt: null, mockMode: true } });
    open([makeThread()]);
    render(<ConversationPane />);
    await screen.findByText(/acme-org hasn't approved GitThreads/);

    act(() => useSessionStore.setState({ session: { status: 'signedIn', account: null, authMethod: 'pat', tokenExpiresAt: null, mockMode: true } }));

    await vi.waitFor(() => expect(fetchConversation).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/hasn't approved GitThreads/)).not.toBeInTheDocument();
  });

  describe('the divider', () => {
    const ANCHOR = '2026-06-01T12:00:00Z';
    const OLD = '2026-06-01T11:00:00Z';
    const LATER = '2026-06-01T13:00:00Z';
    const checkAt = (startedAt: string): PullRequestChecks => ({
      state: 'success',
      totalCount: 1,
      checksUrl: 'https://github.com/acme/frontend/pull/42/checks',
      checks: [{ name: 'lint', workflowName: 'CI', event: 'pull_request', status: 'completed', conclusion: 'success', startedAt, completedAt: null, url: null, isRequired: false }],
    });

    it.each([
      { name: 'a new comment only', newSince: ANCHOR, commentAt: LATER, checkAt: OLD, expected: ['New since you last read'] },
      { name: 'a new check only', newSince: ANCHOR, commentAt: OLD, checkAt: LATER, expected: ['PR checks changed since you last read'] },
      { name: 'a new comment and a new check', newSince: ANCHOR, commentAt: LATER, checkAt: LATER, expected: ['New since you last read'] },
      { name: 'a thread read at open', newSince: null, commentAt: LATER, checkAt: LATER, expected: [] },
    ])('should show the right divider for $name', async ({ newSince, commentAt, checkAt: startedAt, expected }) => {
      installTauriMocks({
        get_cached_conversation: () => null,
        fetch_conversation: () => makeConversation({ items: [comment('c0', OLD, 'Seen'), comment('c1', commentAt, 'Hello')] }),
        fetch_pr_checks: () => checkAt(startedAt),
        mark_read: () => ({ threads: [], removedThreadIds: [] }),
      });
      open([makeThread({ unread: newSince !== null, newSince })]);
      render(<ConversationPane />);
      await screen.findByText('Hello');
      await screen.findByRole('button', { name: 'PR checks details' });

      expect(screen.queryAllByRole('separator').map((separator) => separator.getAttribute('aria-label'))).toEqual(expected);
    });

    it('should place the checks divider before the PR checks section', async () => {
      installTauriMocks({
        get_cached_conversation: () => null,
        fetch_conversation: () => makeConversation({ items: [comment('c0', OLD, 'Seen'), comment('c1', OLD, 'Hello')] }),
        fetch_pr_checks: () => checkAt(LATER),
        mark_read: () => ({ threads: [], removedThreadIds: [] }),
      });
      open([makeThread({ unread: true, newSince: ANCHOR })]);
      render(<ConversationPane />);

      const divider = await screen.findByRole('separator', { name: 'PR checks changed since you last read' });

      expect(divider.compareDocumentPosition(screen.getByRole('region', { name: 'PR checks' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
  });
});
