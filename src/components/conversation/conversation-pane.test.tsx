import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { formatTime } from '../app-shell/format-time';
import type { Conversation } from '../../ipc/bindings/Conversation';
import type { ConversationEntry } from '../../ipc/bindings/ConversationEntry';
import type { ConversationError } from '../../ipc/bindings/ConversationError';
import type { ConversationItem } from '../../ipc/bindings/ConversationItem';
import type { SyncStatus } from '../../ipc/bindings/SyncStatus';
import type { Thread } from '../../ipc/bindings/Thread';
import { useInboxStore } from '../../store/inbox-store';
import { useRestoreStore } from '../../store/restore-store';
import { usePreferencesStore } from '../../store/preferences-store';
import { useSessionStore } from '../../store/session-store';
import { useSyncStore } from '../../store/sync-store';
import { useViewStore } from '../../store/view-store';
import { useWhatsNewStore } from '../../store/whats-new-store';
import { useWindowFocusStore } from '../../store/window-focus-store';
import { emitMockEvent, installTauriMocks } from '../../test/tauri-mocks';
import { setAnnouncer } from '../live-region/announce';
import { makeCiRun, makeConversation, makeThread } from './conversation-fixtures';
import type { PullRequestChecks } from '../../ipc/bindings/PullRequestChecks';
import { ConversationPane } from './conversation-pane';
import { setReportedOnline } from '../../test/reported-connection';

const idle: SyncStatus = { state: 'idle', lastUpdatedAt: '2026-06-01T12:00:00Z', firstSyncLeft: null };
const offline: SyncStatus = { state: 'offline', lastUpdatedAt: '2026-06-01T12:00:00Z', firstSyncLeft: null };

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
  return { type: 'comment', id, author: null, createdAt, bodyHtml: `<p>${text}</p>`, reviewState: null, onBehalfOf: [], path: null, diffHunk: null, previousReviewState: null, minimized: null, edited: null, truncated: false, children: [] };
}

function open(threads: Thread[], id: string | null = threads[0]?.id ?? null) {
  useInboxStore.setState({ threads, pending: new Map() });
  useViewStore.setState({ openId: id });
}

describe('ConversationPane', () => {
  beforeEach(() => {
    usePreferencesStore.setState({ singleKeyShortcuts: false });
    useInboxStore.setState({ threads: [], incoming: null, pending: new Map(), openedThread: null });
    useViewStore.setState({ nav: { kind: 'bookmarked' }, scope: 'view', query: '', openId: null, selection: new Set(), failure: null, dividerSince: null });
    useSyncStore.setState({ syncStatus: idle, rateLimitResumeAt: null });
    useSessionStore.setState({ session: null });
  });

  it('should ask to select an item when nothing is open in a Need attention view', () => {
    useViewStore.setState({ nav: { kind: 'attention' } });
    installTauriMocks({});
    render(<ConversationPane />);

    expect(screen.getByRole('heading', { name: 'Select an item to read it' })).toBeInTheDocument();
  });

  it('should show the prompt, not the update announcement, after an opened thread closes', async () => {
    installTauriMocks({ get_cached_conversation: () => makeConversation(), fetch_conversation: () => makeConversation() });
    useWhatsNewStore.setState({ announcement: { version: '0.2.0', skipLine: 'Or carry on.' } });
    render(<ConversationPane />);
    expect(screen.getByRole('heading', { name: 'GitThreads 0.2.0 is here' })).toBeInTheDocument();

    act(() => open([makeThread()]));
    expect(await screen.findByRole('heading', { name: 'Fix the flaky test #42' })).toBeInTheDocument();
    act(() => useViewStore.setState({ openId: null }));

    expect(screen.getByRole('heading', { name: 'Select a thread to read it' })).toBeInTheDocument();
  });

  it('should show an opened Done thread that no list shows, and mark it read without listing it', async () => {
    const markRead = vi.fn(() => ({ threads: [], removedRowKeys: [makeThread().rowKey] }));
    installTauriMocks({ get_cached_conversation: () => makeConversation(), fetch_conversation: () => makeConversation(), mark_read: markRead });
    useInboxStore.setState({ openedThread: makeThread({ isDone: true, unread: true }) });
    open([], makeThread().rowKey);
    render(<ConversationPane />);

    expect(await screen.findByRole('heading', { name: 'Fix the flaky test #42' })).toBeInTheDocument();
    await vi.waitFor(() => expect(markRead).toHaveBeenCalledExactlyOnceWith({ ids: ['t1'] }));
    await vi.waitFor(() => expect(useInboxStore.getState().pending.size).toBe(0));
    expect(useInboxStore.getState().threads).toEqual([]);
  });

  it('should show a thread of the Done list as read once it opens', async () => {
    let unread = true;
    const markRead = vi.fn(() => {
      unread = false;
      return { threads: [], removedRowKeys: [makeThread().rowKey] };
    });
    installTauriMocks({
      get_cached_conversation: () => null,
      fetch_conversation: () => makeConversation(),
      mark_read: markRead,
      list_done_threads: () => [makeThread({ isDone: true, unread })],
    });
    useViewStore.setState({ nav: { kind: 'done' } });
    await vi.waitFor(() => expect(useInboxStore.getState().doneThreads?.[0].unread).toBe(true));
    open([], makeThread().rowKey);
    render(<ConversationPane />);

    await vi.waitFor(() => expect(useInboxStore.getState().doneThreads?.[0].unread).toBe(false));
    expect(markRead).toHaveBeenCalledExactlyOnceWith({ ids: ['t1'] });
  });

  it('should keep a restored divider while the open thread waits for the inbox', async () => {
    const thread = makeThread();
    const dividerSince = { rowKey: thread.rowKey, since: { time: '2026-06-01T10:00:00Z', headOid: null } };
    installTauriMocks({ get_cached_conversation: () => makeConversation(), fetch_conversation: () => new Promise<Conversation>(() => undefined) });
    useRestoreStore.setState({ content: 0 });
    useViewStore.setState({ openId: thread.rowKey, dividerSince });
    render(<ConversationPane />);

    act(() => useInboxStore.setState({ threads: [thread] }));
    await screen.findByText('Open');

    expect(useViewStore.getState().dividerSince).toEqual(dividerSince);
  });

  it.each([
    { name: 'mark a restored unread thread read only once the window has focus', markedRead: null, readsAfterFocus: 1 },
    { name: 'leave a restored thread unread when the replaced page had already marked it read', markedRead: { key: 't1', wholeThread: true }, readsAfterFocus: 0 },
  ])('should $name', async ({ markedRead, readsAfterFocus }) => {
    const markRead = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation(), mark_read: markRead });
    useWindowFocusStore.setState({ focused: false });
    useRestoreStore.setState({ content: 0 });
    useViewStore.setState({ openId: 't1', markedRead });
    render(<ConversationPane />);
    act(() => useInboxStore.setState({ threads: [makeThread({ unread: true })] }));
    await screen.findByText('Open');
    await act(async () => undefined);
    expect(markRead).not.toHaveBeenCalled();

    await act(async () => useWindowFocusStore.setState({ focused: true }));

    expect(markRead).toHaveBeenCalledTimes(readsAfterFocus);
  });

  it('should open a restored long thread with the same hidden items expanded', async () => {
    const items = Array.from({ length: 50 }, (_, index) => comment(`c${index}`, new Date(Date.UTC(2026, 5, 1, 0, index)).toISOString(), `Comment ${index}`));
    installTauriMocks({ get_cached_conversation: () => makeConversation({ items }), fetch_conversation: () => makeConversation({ items }) });
    open([makeThread()]);
    const { unmount: closeReplaced } = render(<ConversationPane />);
    await userEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    closeReplaced();

    useRestoreStore.setState({ content: 0 });
    const { unmount: closeRestored } = render(<ConversationPane />);
    expect(await screen.findByText('Comment 20')).toBeInTheDocument();
    closeRestored();

    // Opened again later, it starts collapsed as usual.
    render(<ConversationPane />);
    await screen.findByRole('button', { name: 'Load more' });
    expect(screen.queryByText('Comment 20')).not.toBeInTheDocument();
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

  it('should keep the saved conversation and warn that it could not be refreshed when revalidation fails', async () => {
    installTauriMocks({ get_cached_conversation: () => makeConversation(), fetch_conversation: () => Promise.reject({ kind: 'other', message: 'boom' } satisfies ConversationError) });
    open([makeThread()]);
    render(<ConversationPane />);

    expect(await screen.findByRole('region', { name: "Couldn't refresh this conversation." })).toHaveTextContent('boom. This may be out of date.');
    expect(screen.getByText('Open')).toBeInTheDocument();
  });

  it('should keep the saved conversation and name lost access when the refresh is forbidden', async () => {
    installTauriMocks({ get_cached_conversation: () => makeConversation(), fetch_conversation: () => Promise.reject({ kind: 'forbidden' } satisfies ConversationError) });
    open([makeThread()]);
    render(<ConversationPane />);

    expect(await screen.findByRole('region', { name: 'You may have lost access to this pull request.' })).toBeInTheDocument();
    expect(screen.getByText('Open')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: "Couldn't load this conversation." })).not.toBeInTheDocument();
  });

  it('should warn of lost access and show no PR checks section when the checks request is forbidden', async () => {
    installTauriMocks({ get_cached_conversation: () => makeConversation(), fetch_conversation: () => makeConversation(), fetch_pr_checks: () => Promise.reject({ kind: 'forbidden' } satisfies ConversationError) });
    open([makeThread()]);
    render(<ConversationPane />);

    expect(await screen.findByRole('region', { name: 'You may have lost access to this pull request.' })).toBeInTheDocument();
    expect(screen.getByText('Open')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'PR checks' })).not.toBeInTheDocument();
  });

  it.each([
    { name: 'GitHub confirmed the conversation', fetchConversation: () => makeConversation(), note: false },
    { name: 'the refresh is still waiting', fetchConversation: () => new Promise<Conversation>(() => undefined), note: true },
  ])('should call the conversation a saved copy beside a checks access error only when it is one: $name', async ({ fetchConversation, note }) => {
    installTauriMocks({ get_cached_conversation: () => makeConversation(), fetch_conversation: fetchConversation, fetch_pr_checks: () => Promise.reject({ kind: 'forbidden' } satisfies ConversationError) });
    open([makeThread()]);
    render(<ConversationPane />);

    const banner = await screen.findByRole('region', { name: 'You may have lost access to this pull request.' });
    expect(banner.textContent?.includes('This may be out of date.')).toBe(note);
  });

  it('should show no banner when the refresh fails offline with a saved copy', async () => {
    installTauriMocks({ get_cached_conversation: () => makeConversation(), fetch_conversation: () => Promise.reject({ kind: 'offline' } satisfies ConversationError) });
    open([makeThread()]);
    render(<ConversationPane />);

    expect(await screen.findByText('Open')).toBeInTheDocument();
    await act(async () => undefined);
    expect(screen.queryByRole('region', { name: /Couldn't (load|refresh)|offline/ })).not.toBeInTheDocument();
  });

  it.each([
    { error: { kind: 'notFound' } satisfies ConversationError, authMethod: 'pat' as const, reason: 'The pull request may have been deleted, or you lost access to it.' },
    {
      error: { kind: 'forbidden' } satisfies ConversationError,
      authMethod: 'pat' as const,
      reason: 'GitHub denied access. Check that your token can read this repository, or ask an owner of the repository or its organization for access.',
    },
    { error: { kind: 'forbidden' } satisfies ConversationError, authMethod: 'oauth' as const, reason: 'GitHub denied access. Ask an owner of the repository or its organization for access.' },
    { error: { kind: 'other', message: 'Something went wrong.' } satisfies ConversationError, authMethod: 'pat' as const, reason: 'Something went wrong.' },
  ])('should show the reason for a $error.kind error with a $authMethod sign-in', async ({ error, authMethod, reason }) => {
    useSessionStore.setState({ session: { status: 'signedIn', account: null, authMethod, tokenExpiresAt: null, mockMode: true } });
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => Promise.reject(error) });
    open([makeThread()]);
    render(<ConversationPane />);

    expect(await screen.findByRole('heading', { name: "Couldn't load this conversation." })).toBeInTheDocument();
    expect(screen.getByText(reason)).toBeInTheDocument();
  });

  it('should announce a load error once, with the title and description it shows', async () => {
    const messages: string[] = [];
    setAnnouncer((message) => messages.push(message));
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => Promise.reject({ kind: 'other', message: 'GitHub returned 500' } satisfies ConversationError) });
    open([makeThread()]);
    render(<ConversationPane />);

    await vi.waitFor(() => expect(messages).toEqual(["Couldn't load this conversation. GitHub returned 500."]));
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

  it('should move focus to the pane body on Try again, then to the new message when the retry fails too, without announcing again', async () => {
    const user = userEvent.setup();
    const messages: string[] = [];
    setAnnouncer((message) => messages.push(message));
    const retried = deferred<Conversation>();
    const fetchConversation = vi.fn<() => Promise<Conversation>>().mockRejectedValueOnce({ kind: 'other', message: 'boom' }).mockReturnValueOnce(retried.promise);
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetchConversation });
    open([makeThread()]);
    render(<ConversationPane />);

    await user.click((await screen.findAllByRole('button', { name: 'Try again' }))[0]);

    expect(screen.getByRole('status')).toHaveTextContent('Loading conversation');
    // The pane body has no role, so focus is read from the document.
    /* eslint-disable testing-library/no-node-access */
    const body = document.activeElement;
    expect(body).not.toBe(document.body);
    expect(body).toContainElement(screen.getByRole('status'));
    /* eslint-enable testing-library/no-node-access */
    await act(async () => retried.reject({ kind: 'other', message: 'still broken' }));

    const message = await screen.findByRole('group', { name: "Couldn't load this conversation." });
    expect(message).toHaveFocus();
    expect(message).toHaveAccessibleDescription('still broken.');
    expect(messages).toEqual(["Couldn't load this conversation. boom."]);
    setAnnouncer(null);
  });

  it('should offer no Try again when a rate limit will be retried automatically', async () => {
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => Promise.reject({ kind: 'rateLimited', resumeAt: new Date(Date.now() + 10 * 60_000).toISOString() } satisfies ConversationError) });
    open([makeThread()]);
    render(<ConversationPane />);

    // The app banner gives the reason and the time, so the pane shows only what is missing.
    const missing = await screen.findByRole('group', { name: "Couldn't load this conversation." });
    expect(missing).not.toHaveTextContent(/rate limit/);
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('should never paint the rate limit reason in the pane, even for one frame', async () => {
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => Promise.reject({ kind: 'rateLimited', resumeAt: new Date(Date.now() + 10 * 60_000).toISOString() } satisfies ConversationError) });
    open([makeThread()]);
    let shown = false;
    // A MutationObserver sees every DOM state, including one replaced before the next poll of findByRole.
    const observer = new MutationObserver(() => {
      shown ||= /rate limit/.test(document.body.textContent ?? '');
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    render(<ConversationPane />);

    await screen.findByRole('group', { name: "Couldn't load this conversation." });
    observer.disconnect();
    expect(shown).toBe(false);
  });

  it('should leave a rate limit over a saved copy to the app banner', async () => {
    const resumeAt = new Date(Date.now() + 10 * 60_000).toISOString();
    useSyncStore.setState({ rateLimitResumeAt: resumeAt });
    installTauriMocks({
      get_cached_conversation: () => makeConversation(),
      fetch_conversation: () => Promise.reject({ kind: 'rateLimited', resumeAt } satisfies ConversationError),
      fetch_pr_checks: () => new Promise<PullRequestChecks>(() => undefined),
    });
    open([makeThread()]);
    render(<ConversationPane />);

    expect(await screen.findByText('Open')).toBeInTheDocument();
    await act(async () => undefined);
    expect(screen.queryByRole('region', { name: "Couldn't refresh this conversation." })).not.toBeInTheDocument();
  });

  it('should show only the PR checks title when the pane banner gives the same reason', async () => {
    installTauriMocks({
      get_cached_conversation: () => makeConversation(),
      fetch_conversation: () => Promise.reject({ kind: 'serverError' } satisfies ConversationError),
      fetch_pr_checks: () => Promise.reject({ kind: 'serverError' } satisfies ConversationError),
    });
    open([makeThread()]);
    render(<ConversationPane />);

    expect(await screen.findByRole('region', { name: "Couldn't refresh this conversation." })).toHaveTextContent('GitHub had a problem');
    const checks = screen.getByRole('region', { name: 'PR checks' });
    expect(await within(checks).findByText("Couldn't load PR checks.")).toBeVisible();
    expect(within(checks).queryByText(/GitHub had a problem/)).not.toBeInTheDocument();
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

  describe('when the checks answer says the conversation is out of date', () => {
    const checks = (conversationOutdated: boolean): PullRequestChecks => ({ state: null, headRefOid: 'abc', mergeConflicts: false, autoMerge: false, checks: [], totalCount: 0, checksUrl: '', conversationOutdated, stack: null });

    it('should fetch the conversation once more and keep the old one on screen until it arrives', async () => {
      const newer = deferred<Conversation>();
      const fetchConversation = vi
        .fn<() => Conversation | Promise<Conversation>>()
        .mockReturnValueOnce(makeConversation({ state: 'open' }))
        .mockReturnValue(newer.promise);
      const fetchChecks = vi.fn(() => checks(true));
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetchConversation, fetch_pr_checks: fetchChecks });
      open([makeThread()]);
      render(<ConversationPane />);

      await waitFor(() => expect(fetchConversation).toHaveBeenCalledTimes(2));
      expect(screen.getByText('Open')).toBeInTheDocument();
      expect(screen.queryByText('Loading conversation')).not.toBeInTheDocument();
      await act(async () => newer.resolve(makeConversation({ state: 'merged' })));

      expect(screen.getByText('Merged')).toBeInTheDocument();
      expect(fetchConversation).toHaveBeenCalledTimes(2);
      expect(fetchChecks).toHaveBeenCalledTimes(1);
    });

    it('should not fetch for another thread that opened before the answer', async () => {
      const late = deferred<PullRequestChecks>();
      const fetchConversation = vi.fn(({ threadId }: { threadId: string }) => makeConversation({ threadId }));
      const fetchChecks = vi.fn(({ threadId }: { threadId: string }) => (threadId === 't1' ? late.promise : checks(false)));
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetchConversation, fetch_pr_checks: fetchChecks });
      open([makeThread(), makeThread({ id: 't2' })]);
      render(<ConversationPane />);
      await waitFor(() => expect(fetchChecks).toHaveBeenCalledTimes(1));

      act(() => useViewStore.setState({ openId: 't2' }));
      await waitFor(() => expect(fetchChecks).toHaveBeenCalledTimes(2));
      await act(async () => late.resolve(checks(true)));

      expect(fetchConversation.mock.calls.map(([{ threadId }]) => threadId)).toEqual(['t1', 't2']);
    });
  });

  it('should fetch the PR checks again when a sync moves the updatedAt of the open thread', async () => {
    const result = (state: PullRequestChecks['state'], status: 'completed' | 'inProgress'): PullRequestChecks => ({
      state,
      headRefOid: 'abcdef0123456789abcdef0123456789abcdef01',
      mergeConflicts: false,
      autoMerge: false,
      totalCount: 1,
      checksUrl: 'https://github.com/acme/frontend/pull/42/checks',
      conversationOutdated: false,
      stack: null,
      checks: [{ name: 'lint', workflowName: 'CI', event: 'pull_request', status, conclusion: status === 'completed' ? 'success' : null, startedAt: null, completedAt: null, url: null, isRequired: false }],
    });
    const fetchChecks = vi.fn<() => Promise<PullRequestChecks>>().mockResolvedValueOnce(result('success', 'completed')).mockResolvedValue(result('pending', 'inProgress'));
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation(), fetch_pr_checks: fetchChecks });
    const thread = makeThread({ unread: false });
    open([thread]);
    render(<ConversationPane />);
    expect(await screen.findByText('All checks have passed')).toBeInTheDocument();

    act(() => useInboxStore.setState({ threads: [{ ...thread, updatedAt: '2030-01-01T00:00:00Z' }] }));

    expect(await screen.findByText("Some checks haven't completed yet")).toBeInTheDocument();
    expect(fetchChecks).toHaveBeenCalledTimes(2);
  });

  describe('the check mark on the head commit', () => {
    const HEAD_OID = 'abcdef0123456789abcdef0123456789abcdef01';
    const PENDING = "Some checks haven't completed yet";
    const PASSED = 'All checks have passed';
    const commit = (id: string, abbreviatedOid: string, headline: string): ConversationItem => ({
      type: 'commit',
      id,
      author: null,
      authorName: null,
      abbreviatedOid,
      headline,
      url: `https://github.com/acme/frontend/commit/${abbreviatedOid}`,
      createdAt: '2026-06-01T11:00:00Z',
      checkState: 'pending',
    });
    const answer = (state: PullRequestChecks['state']): PullRequestChecks => ({
      state,
      headRefOid: HEAD_OID,
      mergeConflicts: false,
      autoMerge: false,
      checks: [],
      totalCount: 0,
      checksUrl: 'https://github.com/acme/frontend/pull/42/checks',
      conversationOutdated: false,
      stack: null,
    });
    // One name per commit that has a mark, in timeline order: the older commit, then the head commit.
    const marks = () => screen.queryAllByRole('img', { name: /checks/ }).map((mark) => mark.getAttribute('aria-label'));

    function openWithChecks(fetchChecks: () => PullRequestChecks | Promise<PullRequestChecks>) {
      installTauriMocks({
        get_cached_conversation: () => null,
        fetch_conversation: () => makeConversation({ items: [commit('k1', '1111111', 'Older commit'), commit('k2', HEAD_OID.slice(0, 9), 'Head commit')] }),
        fetch_pr_checks: fetchChecks,
      });
      const thread = makeThread({ unread: false });
      open([thread]);
      render(<ConversationPane />);
      return thread;
    }

    it('should show the live result on the head commit only, once the checks answer', async () => {
      const checks = deferred<PullRequestChecks>();
      openWithChecks(() => checks.promise);
      await screen.findByRole('link', { name: 'Head commit' });
      expect(marks()).toEqual([PENDING, PENDING]);

      await act(async () => checks.resolve(answer('success')));

      expect(marks()).toEqual([PENDING, PASSED]);
    });

    it('should show no mark on the head commit when it has no checks', async () => {
      const checks = deferred<PullRequestChecks>();
      openWithChecks(() => checks.promise);
      await screen.findByRole('link', { name: 'Head commit' });
      expect(marks()).toEqual([PENDING, PENDING]);

      await act(async () => checks.resolve(answer(null)));

      expect(marks()).toEqual([PENDING]);
    });

    it.each(['offline', 'signInUnreadable'] as const)('should go back to the saved mark when the next checks request fails: %s', async (kind) => {
      const fetchChecks = vi
        .fn<() => Promise<PullRequestChecks>>()
        .mockResolvedValueOnce(answer('success'))
        .mockRejectedValue({ kind } satisfies ConversationError);
      const thread = openWithChecks(fetchChecks);
      await vi.waitFor(() => expect(marks()).toEqual([PENDING, PASSED]));

      act(() => useInboxStore.setState({ threads: [{ ...thread, updatedAt: '2030-01-01T00:00:00Z' }] }));

      await vi.waitFor(() => expect(marks()).toEqual([PENDING, PENDING]));
    });
  });

  it('should explain that the conversation is not loaded when offline and uncached', async () => {
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => Promise.reject({ kind: 'offline' } satisfies ConversationError) });
    useSyncStore.setState({ syncStatus: offline });
    open([makeThread()]);
    render(<ConversationPane />);

    expect(await screen.findByRole('heading', { name: "This conversation isn't loaded yet." })).toBeInTheDocument();
    expect(screen.getByText('Loading will start once GitThreads connects to GitHub.')).toBeInTheDocument();
  });

  it('should not refetch in a loop when GitHub reports offline but the sync status does not', async () => {
    const fetchConversation = vi.fn<() => Promise<Conversation>>().mockRejectedValue({ kind: 'offline' });
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetchConversation });
    open([makeThread()]);
    render(<ConversationPane />);

    await screen.findByText(/once GitThreads connects/);
    await act(async () => undefined);

    expect(fetchConversation).toHaveBeenCalledOnce();
  });

  it('should show no error with a saved copy when the sign-in is unreadable, and fetch again after the next good sync', async () => {
    const saved = makeConversation();
    const fetchConversation = vi.fn<() => Promise<Conversation>>().mockRejectedValueOnce({ kind: 'signInUnreadable' }).mockResolvedValue(makeConversation());
    installTauriMocks({ get_cached_conversation: () => saved, fetch_conversation: fetchConversation });
    useSyncStore.setState({ syncStatus: { state: 'signInUnreadable', lastUpdatedAt: '2026-06-01T12:00:00Z', firstSyncLeft: null } });
    open([makeThread()]);
    render(<ConversationPane />);

    await vi.waitFor(() => expect(fetchConversation).toHaveBeenCalledTimes(1));
    await act(async () => undefined);
    expect(screen.queryByRole('region', { name: /Couldn't (load|refresh)/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();

    act(() => useSyncStore.getState().setSyncStatus(idle));

    await vi.waitFor(() => expect(fetchConversation).toHaveBeenCalledTimes(2));
  });

  it('should say the conversation could not load, with no loading state or button, when the sign-in is unreadable and no copy is saved', async () => {
    const fetchConversation = vi.fn<() => Promise<Conversation>>().mockRejectedValueOnce({ kind: 'signInUnreadable' }).mockResolvedValue(makeConversation());
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetchConversation });
    useSyncStore.setState({ syncStatus: { state: 'signInUnreadable', lastUpdatedAt: '2026-06-01T12:00:00Z', firstSyncLeft: null } });
    open([makeThread()]);
    render(<ConversationPane />);

    expect(await screen.findByRole('heading', { name: "Couldn't load this conversation." })).toBeInTheDocument();
    expect(screen.queryByText('Loading conversation')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();

    act(() => useSyncStore.getState().setSyncStatus(idle));

    await vi.waitFor(() => expect(fetchConversation).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole('heading', { name: "Couldn't load this conversation." })).not.toBeInTheDocument();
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
    setReportedOnline(false);
    installTauriMocks({ get_cached_conversation: () => makeConversation(), fetch_conversation: () => makeConversation() });
    useSyncStore.setState({ syncStatus: offline });
    open([makeThread()]);
    render(<ConversationPane />);

    const done = await screen.findByRole('button', { name: 'Mark as done' });
    expect(done).toHaveAttribute('aria-disabled', 'true');
    expect(done).toHaveAccessibleDescription('Unavailable offline');
  });

  it('should name the rate limit time in the header tooltip while rate limited', async () => {
    const resumeAt = new Date(Date.now() + 10 * 60_000).toISOString();
    installTauriMocks({ get_cached_conversation: () => makeConversation(), fetch_conversation: () => makeConversation() });
    useSyncStore.setState({ syncStatus: { state: 'rateLimited', lastUpdatedAt: null, firstSyncLeft: null, resumeAt } });
    open([makeThread()]);
    render(<ConversationPane />);

    const done = await screen.findByRole('button', { name: 'Mark as done' });
    expect(done).toHaveAttribute('aria-disabled', 'true');
    expect(done).toHaveAccessibleDescription(`Unavailable until ${formatTime(resumeAt)}`);
  });

  it.each([{ strict: false }, { strict: true }])('should mark an unread thread read exactly once per open (strict mode: $strict)', async ({ strict }) => {
    const markRead = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation(), mark_read: markRead });
    open([makeThread({ unread: true })]);
    const pane = <ConversationPane />;
    render(strict ? <StrictMode>{pane}</StrictMode> : pane);
    await screen.findByText('Open');

    await vi.waitFor(() => expect(markRead).toHaveBeenCalledTimes(1));
    expect(markRead).toHaveBeenCalledWith({ ids: ['t1'] });
  });

  it('should leave an unread thread unread while its conversation fails to load, and mark it read once a load works', async () => {
    const markRead = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
    const fetchConversation = vi.fn((): Promise<Conversation> => Promise.reject({ kind: 'other', message: 'boom' } satisfies ConversationError));
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetchConversation, mark_read: markRead });
    open([makeThread({ unread: true })]);
    render(<ConversationPane />);
    await screen.findByRole('button', { name: 'Try again' });
    expect(markRead).not.toHaveBeenCalled();

    fetchConversation.mockImplementation(() => Promise.resolve(makeConversation()));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));

    await vi.waitFor(() => expect(markRead).toHaveBeenCalledTimes(1));
    expect(markRead).toHaveBeenCalledWith({ ids: ['t1'] });
  });

  it('should leave an unread thread unread when only a saved copy shows because the refresh failed', async () => {
    const markRead = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
    installTauriMocks({ get_cached_conversation: () => makeConversation(), fetch_conversation: () => Promise.reject({ kind: 'other', message: 'boom' } satisfies ConversationError), mark_read: markRead });
    open([makeThread({ unread: true })]);
    render(<ConversationPane />);

    await screen.findByRole('region', { name: "Couldn't refresh this conversation." });
    expect(markRead).not.toHaveBeenCalled();
  });

  it('should show a conversation whose replies did not load, say so, and leave the thread unread', async () => {
    const markRead = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ repliesMissing: true, items: [comment('c1', '2026-06-01T10:00:00Z', 'Still readable')] }), mark_read: markRead });
    open([makeThread({ unread: true })]);
    render(<ConversationPane />);

    expect(await screen.findByRole('region', { name: 'Some replies to review comments may be missing.' })).toBeInTheDocument();
    expect(screen.getByText('Still readable')).toBeInTheDocument();
    expect(markRead).not.toHaveBeenCalled();
  });

  const unreachable: { name: string; status: SyncStatus }[] = [
    { name: 'offline', status: offline },
    { name: 'rate limited', status: { state: 'rateLimited', lastUpdatedAt: idle.lastUpdatedAt, firstSyncLeft: null, resumeAt: new Date(Date.now() + 60_000).toISOString() } },
  ];

  it.each(unreachable)('should mark a thread opened while $name read once, after the first good sync once GitHub is reachable', async ({ status }) => {
    const markRead = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
    installTauriMocks({ get_cached_conversation: () => makeConversation(), fetch_conversation: () => makeConversation(), mark_read: markRead });
    useSyncStore.setState({ syncStatus: status });
    open([makeThread({ unread: true })]);
    render(<ConversationPane />);
    await screen.findByText('Open');
    expect(markRead).not.toHaveBeenCalled();

    // Reachable again, but the sync that brings in what happened meanwhile hasn't finished.
    act(() => useSyncStore.setState({ syncStatus: { state: 'syncing', lastUpdatedAt: idle.lastUpdatedAt, firstSyncLeft: null } }));
    expect(markRead).not.toHaveBeenCalled();

    act(() => useSyncStore.setState({ syncStatus: { state: 'idle', lastUpdatedAt: '2026-06-01T12:05:00Z', firstSyncLeft: null } }));
    await vi.waitFor(() => expect(markRead).toHaveBeenCalledTimes(1));
    expect(markRead).toHaveBeenCalledWith({ ids: ['t1'] });
  });

  it('should not mark a thread read that was closed before GitHub was reachable again', async () => {
    const markRead = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
    installTauriMocks({ get_cached_conversation: () => makeConversation(), fetch_conversation: () => makeConversation(), mark_read: markRead });
    useSyncStore.setState({ syncStatus: offline });
    open([makeThread({ unread: true })]);
    render(<ConversationPane />);
    await screen.findByText('Open');

    act(() => useViewStore.setState({ openId: null }));
    act(() => useSyncStore.setState({ syncStatus: { state: 'idle', lastUpdatedAt: '2026-06-01T12:05:00Z', firstSyncLeft: null } }));

    await screen.findByText('Select a thread to read it');
    expect(markRead).not.toHaveBeenCalled();
  });

  it('should hide the read middle of a long thread, still mark it read, and show the middle on Load more', async () => {
    const user = userEvent.setup();
    const markRead = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
    const items = Array.from({ length: 50 }, (_, index) => comment(`c${index}`, new Date(Date.UTC(2026, 5, 1, 0, index)).toISOString(), `Comment ${index}`));
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ items }), mark_read: markRead });
    // Read up to comment 29, so comments 30 to 49 are new: more than the last 15 that always show.
    open([makeThread({ unread: true, newSince: { time: items[29].createdAt, headOid: null } })]);
    render(<ConversationPane />);

    expect(await screen.findByText('15 hidden items')).toBeInTheDocument();
    expect(screen.getByText('Comment 14')).toBeInTheDocument();
    expect(screen.queryByText('Comment 15')).not.toBeInTheDocument();
    expect(screen.getByRole('separator', { name: 'New since you last read' })).toBeInTheDocument();
    expect(screen.getByText('Comment 30')).toBeInTheDocument();
    await vi.waitFor(() => expect(markRead).toHaveBeenCalledWith({ ids: ['t1'] }));

    await user.click(screen.getByRole('button', { name: 'Load more' }));

    expect(screen.getByText('Comment 15')).toBeInTheDocument();
    expect(screen.getByText('Comment 29')).toBeInTheDocument();
  });

  it('should still hide the middle of a long thread when a shorter saved copy showed first', async () => {
    const items = Array.from({ length: 50 }, (_, index) => comment(`c${index}`, new Date(Date.UTC(2026, 5, 1, 0, index)).toISOString(), `Comment ${index}`));
    const fetched = deferred<Conversation>();
    installTauriMocks({ get_cached_conversation: () => makeConversation({ items: items.slice(0, 20) }), fetch_conversation: () => fetched.promise });
    open([makeThread()]);
    render(<ConversationPane />);
    expect(await screen.findByText('Comment 19')).toBeInTheDocument();

    await act(async () => fetched.resolve(makeConversation({ items })));

    expect(screen.getByText('20 hidden items')).toBeInTheDocument();
  });

  describe('an attention item', () => {
    const mentionItem = { category: 'mention' as const, events: [{ id: 'm1', createdAt: '2026-06-01T02:00:00Z' }], latestEventAt: '2026-06-01T02:00:00Z', unread: true, teams: [] };
    const items = [comment('post', '2026-06-01T01:00:00Z', 'Opening post'), comment('m1', '2026-06-01T02:00:00Z', 'Hey @me'), comment('c2', '2026-06-01T03:00:00Z', 'Later reply')];

    it('should show only its events with the prompt above them', async () => {
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ items }), set_attention_read: () => ({ threads: [], removedRowKeys: [] }) });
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
      const setRead = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
      const markRead = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ items }), set_attention_read: setRead, mark_read: markRead });
      open([makeThread({ unread: true, attention: [mentionItem] })], 't1:mention');
      const pane = <ConversationPane />;
      render(strict ? <StrictMode>{pane}</StrictMode> : pane);
      await screen.findByText('Hey @me');

      await vi.waitFor(() => expect(setRead.mock.calls).toEqual([[{ threadId: 't1', category: 'mention', read: true, eventIds: ['m1'] }]]));
      expect(markRead).not.toHaveBeenCalled();
    });

    it('should expand the whole thread in place on Show all, mark the thread read, and collapse again on Show less', async () => {
      const user = userEvent.setup();
      const messages: string[] = [];
      setAnnouncer((message) => messages.push(message));
      const markRead = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ items }), set_attention_read: () => ({ threads: [], removedRowKeys: [] }), mark_read: markRead });
      open([makeThread({ unread: true, attention: [mentionItem] })], 't1:mention');
      render(<ConversationPane />);

      await user.click(await screen.findByRole('button', { name: 'Show all' }));

      expect(useViewStore.getState().openId).toBe('t1:mention');
      expect(screen.getByRole('heading', { name: 'Showing all activity in this thread' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Show less' })).toHaveFocus();
      expect(screen.getByText('Opening post')).toBeInTheDocument();
      expect(screen.getByText('Later reply')).toBeInTheDocument();
      await vi.waitFor(() => expect(markRead).toHaveBeenCalledWith({ ids: ['t1'] }));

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
      const markRead = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ items }), set_attention_read: () => ({ threads: [], removedRowKeys: [] }), mark_read: markRead });
      open([makeThread({ unread: true, attention: [mentionItem] })], 't1:mention');
      render(<ConversationPane />);

      await user.click((await screen.findAllByRole('button', { name: 'Load more' }))[0]);
      expect(screen.getByRole('button', { name: 'Show all' })).toBeInTheDocument();
      expect(markRead).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: 'Load more' }));

      expect(screen.getByRole('button', { name: 'Show less' })).toBeInTheDocument();
      await vi.waitFor(() => expect(markRead).toHaveBeenCalledWith({ ids: ['t1'] }));
    });

    it('should show only its events again when the item is opened again', async () => {
      const user = userEvent.setup();
      installTauriMocks({
        get_cached_conversation: () => makeConversation({ items }),
        fetch_conversation: () => makeConversation({ items }),
        set_attention_read: () => ({ threads: [], removedRowKeys: [] }),
        mark_read: () => ({ threads: [], removedRowKeys: [] }),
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
      const markRead = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ items: [items[1]] }), set_attention_read: () => ({ threads: [], removedRowKeys: [] }), mark_read: markRead });
      open([makeThread({ unread: true, attention: [mentionItem] })], 't1:mention');
      render(<ConversationPane />);

      expect(await screen.findByText('This thread has no other activity.')).toBeInTheDocument();
      await vi.waitFor(() => expect(markRead).toHaveBeenCalledWith({ ids: ['t1'] }));
    });

    it('should offer Mark thread as done only once the whole thread shows, and mark the thread done and close the item on it', async () => {
      const user = userEvent.setup();
      const markDone = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
      installTauriMocks({
        get_cached_conversation: () => null,
        fetch_conversation: () => makeConversation({ items }),
        set_attention_read: () => ({ threads: [], removedRowKeys: [] }),
        mark_read: () => ({ threads: [], removedRowKeys: [] }),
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
      const markDone = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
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
      const markRead = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ items }), set_attention_read: () => ({ threads: [], removedRowKeys: [] }), mark_read: markRead });
      useInboxStore.setState({ incoming: [makeThread({ unread: true, activityAt: '2026-06-02T12:00:00Z', attention: [mentionItem] })] });
      open([makeThread({ unread: true, attention: [mentionItem] })], 't1:mention');
      render(<ConversationPane />);

      await user.click(await screen.findByRole('button', { name: 'Show all' }));

      expect(screen.getByText('Later reply')).toBeInTheDocument();
      expect(markRead).not.toHaveBeenCalled();
    });

    it('should show the whole conversation and mark the thread read for an item whose events only the notification shows', async () => {
      const markRead = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
      const commitMention = { ...mentionItem, events: [{ id: 'notification:2026-06-01T02:00:00Z', createdAt: '2026-06-01T02:00:00Z' }] };
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ items }), mark_read: markRead });
      open([makeThread({ subjectType: 'Commit', unread: true, attention: [commitMention] })], 't1:mention');
      render(<ConversationPane />);

      expect(await screen.findByText('Opening post')).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'Showing comments that mention you' })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Show all' })).not.toBeInTheDocument();
      await vi.waitFor(() => expect(markRead).toHaveBeenCalledWith({ ids: ['t1'] }));
    });

    it('should show the whole conversation and mark the thread read for a whole-thread item', async () => {
      const markRead = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
      const approval = { ...mentionItem, category: 'approval-requested' as const };
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ items }), mark_read: markRead });
      open([makeThread({ unread: true, attention: [approval] })], 't1:approval-requested');
      render(<ConversationPane />);

      expect(await screen.findByText('Opening post')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Show all' })).not.toBeInTheDocument();
      await vi.waitFor(() => expect(markRead).toHaveBeenCalledWith({ ids: ['t1'] }));
    });

    it('should mark the thread read for an unread whole-thread item even when GitHub reports the thread read', async () => {
      const markRead = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
      const security = { ...mentionItem, category: 'security-alert' as const };
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ items }), mark_read: markRead });
      open([makeThread({ unread: false, attention: [security] })], 't1:security-alert');
      render(<ConversationPane />);
      await screen.findByText('Opening post');

      await vi.waitFor(() => expect(markRead).toHaveBeenCalledWith({ ids: ['t1'] }));
    });
  });

  it('should mark an unread thread read on open without announcing it', async () => {
    const messages: string[] = [];
    setAnnouncer((message) => messages.push(message));
    const markRead = vi.fn(() => ({ threads: [makeThread({ unread: false })], removedRowKeys: [] }));
    const getInbox = vi.fn(() => ({ threads: [], sync: idle, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }));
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
    installTauriMocks({
      get_cached_conversation: () => null,
      fetch_conversation: () => makeConversation(),
      mark_read: () => ({ threads: [], removedRowKeys: [] }),
      get_inbox: () => ({ threads: [makeThread({ unread: false })], sync: idle, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }),
    });
    open([makeThread({ unread: false })]);
    render(<ConversationPane />);
    await screen.findByText('Open');
    act(() => useInboxStore.setState({ threads: [makeThread({ unread: true })] }));

    await user.click(await screen.findByRole('button', { name: 'Mark as read' }));

    await vi.waitFor(() => expect(messages).toEqual(['Marked as read: Fix the flaky test']));
    setAnnouncer(null);
  });

  it('should not mark a read thread read when it opens', async () => {
    const markRead = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation(), mark_read: markRead });
    open([makeThread({ unread: false })]);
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
      useInboxStore.setState({ threads: [makeThread({ unread: false, newSince: { time: '2026-06-03T00:00:00Z', headOid: null } })] });
      return { threads: [], removedRowKeys: [] };
    });
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => conversation, mark_read: markRead });
    open([makeThread({ unread: true, newSince: { time: '2026-06-01T12:00:00Z', headOid: null } })]);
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
      return { threads: [], removedRowKeys: [] };
    });
    const openOnGithub = vi.fn();
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => conversation, mark_read: markRead, open_on_github: openOnGithub });
    open([makeThread({ unread: true, newSince: { time: '2026-06-01T12:00:00Z', headOid: null } })]);
    render(<ConversationPane />);

    expect(await screen.findByText('Fresh')).toBeInTheDocument();
    await vi.waitFor(() => expect(markRead).toHaveBeenCalled());
    await user.click(screen.getByRole('button', { name: 'Open on GitHub' }));

    expect(openOnGithub).toHaveBeenCalledWith({ threadId: makeThread().id, target: { kind: 'thread', newSince: '2026-06-01T12:00:00Z' } });
  });

  describe('with new updates held', () => {
    const conversation = makeConversation({ items: [comment('c0', '2026-05-30T12:00:00Z', 'Seen'), comment('c1', '2026-06-02T12:00:00Z', 'Fresh')] });
    const loaded = makeThread({ unread: true, updatedAt: '2026-06-02T12:00:00Z', activityAt: '2026-06-02T12:00:00Z', newSince: { time: '2026-06-01T12:00:00Z', headOid: null } });

    it('should show only the new updates banner over a failed refresh, and the error once the fetch after Load fails too', async () => {
      const user = userEvent.setup();
      const fetchConversation = vi.fn(() => Promise.reject({ kind: 'other', message: 'boom' } satisfies ConversationError));
      installTauriMocks({ get_cached_conversation: () => makeConversation(), fetch_conversation: fetchConversation, mark_read: () => ({ threads: [], removedRowKeys: [] }) });
      useInboxStore.setState({ incoming: [loaded] });
      open([makeThread({ unread: true })]);
      render(<ConversationPane />);

      await vi.waitFor(() => expect(fetchConversation).toHaveBeenCalledOnce());
      // Lets the rejected fetch reach the pane before checking what it shows.
      await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(screen.getByRole('region', { name: 'This thread has new updates' })).toBeInTheDocument();
      expect(screen.queryByRole('region', { name: "Couldn't refresh this conversation." })).not.toBeInTheDocument();

      await user.click(screen.getAllByRole('button', { name: 'Load' })[0]);

      expect(await screen.findByRole('region', { name: "Couldn't refresh this conversation." })).toBeInTheDocument();
      expect(fetchConversation).toHaveBeenCalledTimes(2);
    });

    it('should leave an unread thread unread on open and mark it read once Load brings in the activity', async () => {
      const user = userEvent.setup();
      const markRead = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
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
      const markRead = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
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
      const markRead = vi.fn(() => ({ threads: [makeThread({ unread: false })], removedRowKeys: [] }));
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
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => conversation, mark_read: () => ({ threads: [], removedRowKeys: [] }) });
      useInboxStore.setState({ incoming: [loaded] });
      open([makeThread({ unread: false })]);
      render(<ConversationPane />);
      expect(await screen.findByText('Fresh')).toBeInTheDocument();
      expect(screen.queryByRole('separator', { name: 'New since you last read' })).not.toBeInTheDocument();

      await user.click(screen.getAllByRole('button', { name: 'Load' })[0]);

      expect(await screen.findByRole('separator', { name: 'New since you last read' })).toBeInTheDocument();
    });
  });

  describe("when the open pull request's own notification arrives after its workflow run", () => {
    const run = makeThread({ id: 'run', rowKey: 'acme/web#1', unread: true });
    const own = makeThread({ id: 'own', rowKey: 'acme/web#1', notificationIds: ['own', 'run'], unread: true, updates: ['commented'], updatedAt: '2026-06-02T12:00:00Z', activityAt: '2026-06-02T12:00:00Z' });

    async function openRun() {
      const markRead = vi.fn(() => ({ threads: [{ ...run, unread: false }], removedRowKeys: [] }));
      const fetchConversation = vi.fn(() => makeConversation());
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetchConversation, mark_read: markRead });
      open([run], 'acme/web#1');
      render(<ConversationPane />);
      await vi.waitFor(() => expect(useInboxStore.getState().threads[0].unread).toBe(false));
      expect(markRead).toHaveBeenCalledExactlyOnceWith({ ids: ['run'] });
      return { markRead, fetchConversation };
    }

    it('should keep the row open and leave its unseen comment unread', async () => {
      const { markRead, fetchConversation } = await openRun();

      act(() => useInboxStore.setState({ threads: [own] }));

      await vi.waitFor(() => expect(fetchConversation).toHaveBeenLastCalledWith(expect.objectContaining({ threadId: 'own' })));
      expect(await screen.findByText('Open')).toBeInTheDocument();
      expect(markRead).toHaveBeenCalledOnce();
      expect(useInboxStore.getState().threads[0].unread).toBe(true);
    });

    it('should mark both notifications read once Load shows the comment', async () => {
      const user = userEvent.setup();
      const { markRead } = await openRun();

      act(() => useInboxStore.setState({ incoming: [own] }));
      const load = await screen.findAllByRole('button', { name: 'Load' });
      expect(markRead).toHaveBeenCalledOnce();
      await user.click(load[0]);

      await vi.waitFor(() => expect(markRead).toHaveBeenLastCalledWith({ ids: ['own', 'run'] }));
    });
  });

  it('should show no new activity divider in a thread that was already read', async () => {
    const conversation = makeConversation({ items: [comment('c0', '2026-05-30T12:00:00Z', 'Seen'), comment('c1', '2026-06-02T12:00:00Z', 'Fresh')] });
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => conversation });
    open([makeThread({ unread: false, newSince: { time: '2026-06-01T12:00:00Z', headOid: null } })]);
    render(<ConversationPane />);

    expect(await screen.findByText('Fresh')).toBeInTheDocument();
    expect(screen.queryByRole('separator', { name: 'New since you last read' })).not.toBeInTheDocument();
  });

  it('should keep the thread open and not mark it read again when it is marked unread', async () => {
    const user = userEvent.setup();
    // Rust confirms an action with an `inbox-changed` snapshot, which these mocks stand in for.
    const setUnread = (unread: boolean) => () => {
      useInboxStore.setState({ threads: [makeThread({ unread })] });
      return { threads: [], removedRowKeys: [] };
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
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation(), mark_done: () => ({ threads: [], removedRowKeys: [] }) });
    open([makeThread()]);
    render(<ConversationPane />);

    await user.click(await screen.findByRole('button', { name: 'Mark as done' }));

    expect(await screen.findByRole('heading', { name: 'Select a thread to read it' })).toBeInTheDocument();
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

  describe('an image that fails to load', () => {
    const SIGNED = 'https://private-user-images.githubusercontent.com/1/shot.png';
    const FAILED = 'Image failed to load';
    const image = (src: string, alt = 'screenshot') => `<img src="${src}" alt="${alt}">`;
    const withBody = (html: string) => makeConversation({ items: [comment('m1', '2026-06-01T02:00:00Z', html)] });
    type Args = { imageExpired: boolean };
    /** A fetch that shows `shown`, and `reloaded` when an image failed. */
    const fetchMock = (shown: string, reloaded: () => Conversation | Promise<Conversation> = () => withBody(shown)) => vi.fn(({ imageExpired }: Args) => (imageExpired ? reloaded() : withBody(shown)));
    const reloads = (fetch: ReturnType<typeof fetchMock>) => fetch.mock.calls.filter(([args]) => args.imageExpired).length;
    const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

    it.each([
      { view: 'the whole thread', attention: [], openId: 't1' },
      { view: 'the event view', attention: [{ category: 'mention' as const, events: [{ id: 'm1', createdAt: '2026-06-01T02:00:00Z' }], latestEventAt: '2026-06-01T02:00:00Z', unread: false, teams: [] }], openId: 't1:mention' },
    ])('should ask again for an expired link and show the new image in $view', async ({ attention, openId }) => {
      const fetch = fetchMock(image(`${SIGNED}?jwt=old`), () => withBody(image(`${SIGNED}?jwt=new`)));
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetch, set_attention_read: () => ({ threads: [], removedRowKeys: [] }) });
      open([makeThread({ attention })], openId);
      render(<ConversationPane />);

      fireEvent.error(await screen.findByRole('img', { name: 'screenshot' }));

      await vi.waitFor(() => expect(screen.getByRole('img', { name: 'screenshot' })).toHaveAttribute('src', `${SIGNED}?jwt=new`));
      expect(reloads(fetch)).toBe(1);
      expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
    });

    it('should ask once for two images, and after that fails show placeholders, no warning, and ask no more', async () => {
      const reload = deferred<Conversation>();
      const fetch = fetchMock(image(`${SIGNED}?n=1`, 'first') + image(`${SIGNED}?n=2`, 'second') + image(`${SIGNED}?n=3`, 'third'), () => reload.promise);
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetch });
      open([makeThread()]);
      render(<ConversationPane />);

      fireEvent.error(await screen.findByRole('img', { name: 'first' }));
      fireEvent.error(screen.getByRole('img', { name: 'second' }));
      expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
      await act(async () => reload.reject({ kind: 'other', message: 'boom' } satisfies ConversationError));
      expect(screen.getAllByText(FAILED)).toHaveLength(2);
      fireEvent.error(screen.getByRole('img', { name: 'third' }));

      expect(screen.getAllByText(FAILED)).toHaveLength(3);
      expect(reloads(fetch)).toBe(1);
      expect(screen.queryByRole('region', { name: "Couldn't refresh this conversation." })).not.toBeInTheDocument();
    });

    it('should show a placeholder inside its link, with the alt text as plain text, when the answer is unchanged', async () => {
      const shown = withBody(`<a href="https://github.com/user-attachments/assets/1">${image(SIGNED, '&lt;b&gt;diagram&lt;/b&gt;')}</a>`);
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: ({ imageExpired }) => (imageExpired ? { kind: 'unchanged' } : shown) });
      open([makeThread()]);
      render(<ConversationPane />);

      fireEvent.error(await screen.findByRole('img', { name: '<b>diagram</b>' }));

      expect(await screen.findByRole('link', { name: `${FAILED}: <b>diagram</b>` })).toHaveAttribute('href', 'https://github.com/user-attachments/assets/1');
    });

    it.each(['https://avatars.githubusercontent.com/u/1', 'https://private-user-images.githubusercontent.com.example.test/shot.png'])('should show a placeholder at once and not ask again for an image from another host: %s', async (src) => {
      const fetch = fetchMock(image(src));
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetch });
      open([makeThread()]);
      render(<ConversationPane />);

      fireEvent.error(await screen.findByRole('img', { name: 'screenshot' }));

      expect(screen.getByText(FAILED)).toBeInTheDocument();
      expect(reloads(fetch)).toBe(0);
    });

    it('should leave an avatar that fails as it is', async () => {
      installTauriMocks({
        get_cached_conversation: () => null,
        fetch_conversation: () => withBody('<p>Text</p>'),
      });
      open([makeThread()]);
      render(<ConversationPane />);
      await screen.findByText('Text');
      // An avatar is decorative, so it has no `img` role. The first one is the comment's.
      const [avatar] = screen.getAllByRole('presentation').filter((element) => element instanceof HTMLImageElement);

      fireEvent.error(avatar);

      expect(avatar).toBeInTheDocument();
      expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
    });

    it('should ask again from a saved copy whose refresh failed, and confirm the copy when that works', async () => {
      const fetch = vi.fn(({ imageExpired }: Args) => (imageExpired ? withBody(image(SIGNED)) : Promise.reject({ kind: 'other', message: 'boom' } satisfies ConversationError)));
      const markRead = vi.fn(() => ({ threads: [], removedRowKeys: [] }));
      installTauriMocks({ get_cached_conversation: () => withBody(image(SIGNED)), fetch_conversation: fetch, mark_read: markRead });
      open([makeThread({ unread: true })]);
      render(<ConversationPane />);
      await screen.findByRole('region', { name: "Couldn't refresh this conversation." });
      expect(markRead).not.toHaveBeenCalled();

      fireEvent.error(screen.getByRole('img', { name: 'screenshot' }));

      // Only a conversation GitHub confirmed marks the thread read.
      await vi.waitFor(() => expect(markRead).toHaveBeenCalledWith({ ids: ['t1'] }));
    });

    it('should show a placeholder and not ask again while the thread has new updates held', async () => {
      const fetch = fetchMock(image(SIGNED));
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetch });
      useInboxStore.setState({ incoming: [makeThread({ unread: true, updatedAt: '2026-06-02T12:00:00Z', activityAt: '2026-06-02T12:00:00Z' })] });
      open([makeThread({ unread: true })]);
      render(<ConversationPane />);

      fireEvent.error(await screen.findByRole('img', { name: 'screenshot' }));
      await settle();

      expect(screen.getByRole('region', { name: 'This thread has new updates' })).toBeInTheDocument();
      expect(screen.getByText(FAILED)).toBeInTheDocument();
      expect(reloads(fetch)).toBe(0);
    });
  });

  describe('project changes', () => {
    it.each([
      ['pullRequest', 'pull request'],
      ['issue', 'issue'],
    ] as const)('should end a %s that hides project changes with a footer that opens Permissions', async (kind, noun) => {
      const user = userEvent.setup();
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ kind, projectEvents: { kind: 'hidden', count: 2 } }) });
      open([makeThread()]);
      render(<ConversationPane />);

      expect(await screen.findByText(`This ${noun} has project changes that aren't shown because Read project changes is off.`, { exact: false })).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Open Permissions settings' }));

      expect(useViewStore.getState().screen).toBe('settings');
      expect(useViewStore.getState().settingsSection).toBe('permissions');
    });

    it.each([
      ['no hidden changes', { kind: 'hidden', count: 0 }],
      ['included changes', { kind: 'included' }],
      ['no project data', null],
    ] as const)('should show no footer for %s', async (_name, projectEvents) => {
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ state: 'merged', projectEvents }) });
      open([makeThread()]);
      render(<ConversationPane />);
      await screen.findByText('Merged');

      expect(screen.queryByRole('button', { name: 'Open Permissions settings' })).not.toBeInTheDocument();
    });

    it('should fetch the open conversation again when Read project changes changes', async () => {
      const fetchConversation = vi.fn<() => Conversation>(() => makeConversation({ projectEvents: { kind: 'hidden', count: 1 } }));
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetchConversation });
      open([makeThread()]);
      render(<ConversationPane />);
      await screen.findByRole('button', { name: 'Open Permissions settings' });
      await vi.waitFor(() => expect(fetchConversation).toHaveBeenCalledTimes(1));
      fetchConversation.mockImplementation(() => makeConversation({ projectEvents: { kind: 'included' } }));

      await act(async () => emitMockEvent('read-project-changes-changed', null));

      await vi.waitFor(() => expect(fetchConversation).toHaveBeenCalledTimes(2));
      await vi.waitFor(() => expect(screen.queryByRole('button', { name: 'Open Permissions settings' })).not.toBeInTheDocument());
    });
  });

  describe('the details drawer', () => {
    const pullRequest = makeThread({ id: 'pr', title: 'A pull request' });
    const issue = makeThread({ id: 'issue', title: 'An issue', subjectType: 'Issue' });
    const detailsButton = () => screen.getByRole('button', { name: 'Details' });
    const show = (thread: Thread) => act(async () => useViewStore.getState().setOpenId(thread.rowKey));

    beforeEach(() => {
      useViewStore.setState({ detailsOpen: false });
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation() });
      open([pullRequest, issue]);
    });

    async function openDrawer() {
      render(<ConversationPane />);
      await userEvent.click(detailsButton());
    }

    it('should close when another thread opens, and stay closed when the first one opens again', async () => {
      await openDrawer();
      expect(screen.getByRole('dialog', { name: 'Details' })).toBeInTheDocument();

      await show(issue);
      expect(screen.queryByRole('dialog', { name: 'Details' })).not.toBeInTheDocument();

      await show(pullRequest);
      expect(screen.queryByRole('dialog', { name: 'Details' })).not.toBeInTheDocument();
    });
  });

  describe('the box that ends a finished pull request', () => {
    const MERGED = 'Pull request successfully merged and closed';
    const CLOSED = 'Closed with unmerged commits';
    const branch = { name: 'feature', refId: 'ref-1', repoNameWithOwner: 'acme/frontend' };

    it.each([
      { name: 'the merged box when no branch is left to delete', state: 'merged', title: MERGED, branch: null, deleteButtons: 0 },
      { name: 'only the Delete branch box while a merged branch exists', state: 'merged', title: MERGED, branch, deleteButtons: 1 },
      { name: 'the closed box when no branch is left to delete', state: 'closed', title: CLOSED, branch: null, deleteButtons: 0 },
      { name: 'only the Delete branch box while a closed branch exists', state: 'closed', title: CLOSED, branch, deleteButtons: 1 },
    ] as const)('should show $name', async ({ state, title, branch, deleteButtons }) => {
      installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: () => makeConversation({ state, branch }), fetch_pr_checks: () => Promise.reject({ kind: 'other', message: 'boom' } satisfies ConversationError) });
      open([makeThread({ subjectState: state })]);
      render(<ConversationPane />);

      expect(await screen.findAllByRole('heading', { name: title })).toHaveLength(1);
      expect(screen.queryAllByRole('button', { name: 'Delete branch feature' })).toHaveLength(deleteButtons);
      expect(screen.queryByRole('region', { name: 'PR checks' })).not.toBeInTheDocument();
    });
  });

  describe('the divider', () => {
    const ANCHOR = '2026-06-01T12:00:00Z';
    const OLD = '2026-06-01T11:00:00Z';
    const LATER = '2026-06-01T13:00:00Z';
    const checkAt = (startedAt: string): PullRequestChecks => ({
      state: 'success',
      headRefOid: 'abcdef0123456789abcdef0123456789abcdef01',
      mergeConflicts: false,
      autoMerge: false,
      totalCount: 1,
      checksUrl: 'https://github.com/acme/frontend/pull/42/checks',
      conversationOutdated: false,
      stack: null,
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
        mark_read: () => ({ threads: [], removedRowKeys: [] }),
      });
      open([makeThread({ unread: newSince !== null, newSince: newSince === null ? null : { time: newSince, headOid: null } })]);
      render(<ConversationPane />);
      await screen.findByText('Hello');
      await screen.findByRole('button', { name: 'All checks have passed' });

      expect(screen.queryAllByRole('separator').map((separator) => separator.getAttribute('aria-label'))).toEqual(expected);
    });

    it('should place the checks divider before the PR checks section', async () => {
      installTauriMocks({
        get_cached_conversation: () => null,
        fetch_conversation: () => makeConversation({ items: [comment('c0', OLD, 'Seen'), comment('c1', OLD, 'Hello')] }),
        fetch_pr_checks: () => checkAt(LATER),
        mark_read: () => ({ threads: [], removedRowKeys: [] }),
      });
      open([makeThread({ unread: true, newSince: { time: ANCHOR, headOid: null } })]);
      render(<ConversationPane />);

      const divider = await screen.findByRole('separator', { name: 'PR checks changed since you last read' });

      expect(divider.compareDocumentPosition(screen.getByRole('region', { name: 'PR checks' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });
  });
});
