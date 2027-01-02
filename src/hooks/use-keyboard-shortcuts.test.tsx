import { TreeView } from '@primer/react';
import { platform } from '@tauri-apps/plugin-os';
import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NewsList } from '../components/news/news-list';
import { NewsNav } from '../components/news/news-nav';
import { ReminderDialog } from '../components/dialogs/reminder-dialog';
import { KeySequenceHint } from '../components/key-sequence-hint/key-sequence-hint';
import { ThreadList } from '../components/thread-list/thread-list';
import { setAnnouncer } from '../components/live-region/announce';
import type { Thread } from '../ipc/bindings/Thread';
import { useNewsStore } from '../store/news-store';
import { useInboxStore, type TriageKind, type TriageOptions } from '../store/inbox-store';
import { useSyncStore } from '../store/sync-store';
import { usePreferencesStore } from '../store/preferences-store';
import { NO_FILTERS, useViewStore } from '../store/view-store';
import { installTauriMocks } from '../test/tauri-mocks';
import { useKeyboardShortcuts } from './use-keyboard-shortcuts';
import { setReportedOnline } from '../test/reported-connection';

function thread(overrides: Partial<Thread>): Thread {
  return {
    id: 't',
    repoFullName: 'acme/frontend',
    orgLogin: 'acme',
    orgAvatarUrl: '',
    repoName: 'frontend',
    isPrivate: false,
    subjectType: 'PullRequest',
    title: 'A thread',
    number: 1,
    reason: 'review_requested',
    ownerType: 'organization',
    attention: [],
    isAuthor: false,
    advisoryId: null,
    deploymentRun: null,
    isFromViewerPr: false,
    ciOutcome: null,
    rowKey: overrides.id ?? 't',
    notificationIds: [overrides.id ?? 't'],
    canUnsubscribe: true,
    failedWorkflows: [],
    workflowsNeedApproval: false,
    openedByBot: false,
    subjectState: null,
    isDraft: false,
    closeReason: null,
    unread: true,
    updatedAt: '2026-06-01T12:00:00Z',
    activityAt: '2026-06-01T12:00:00Z',
    updates: [],
    bookmarked: false,
    reminder: null,
    unsubscribed: false,
    isDone: false,
    newSince: null,
    branchDeletable: false,
    authorLogin: null,
    authorAvatarUrl: null,
    authorAssociation: null,
    checkStatus: null,
    ...overrides,
  };
}

// jsdom has no layout, so the virtualizer reads its viewport size from `clientHeight`.
const originalHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 600 });
});
afterAll(() => {
  if (originalHeight) {
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', originalHeight);
  }
});

const onShowShortcuts = vi.fn();
const onOpenSettings = vi.fn();
const applyAction = vi.fn((_kind: TriageKind, _ids: string[], _options?: TriageOptions) => Promise.resolve());

/** The kind and ids of each `applyAction` call. */
function actions() {
  return applyAction.mock.calls.map(([kind, ids]) => [kind, ids]);
}

function Harness() {
  useKeyboardShortcuts({ onOpenSettings, onShowShortcuts });
  return (
    <>
      <KeySequenceHint />
      <section id="thread-list" data-pane="list">
        <ThreadList />
      </section>
      <section id="conversation-pane" data-pane="content" tabIndex={-1} aria-label="Conversation" />
    </>
  );
}

function focusRow(title: string) {
  act(() => screen.getByRole('row', { name: new RegExp(title) }).focus());
}

describe('useKeyboardShortcuts', () => {
  beforeEach(() => {
    installTauriMocks({});
    onShowShortcuts.mockClear();
    onOpenSettings.mockClear();
    applyAction.mockClear();
    useInboxStore.setState({
      threads: [thread({ id: 'a', title: 'Alpha' }), thread({ id: 'b', title: 'Beta', unread: false, bookmarked: true, updatedAt: '2026-05-01T12:00:00Z' })],
      incoming: null,
      pending: new Map(),
      openedThread: null,
      applyAction,
    });
    useSyncStore.setState({ syncStatus: null });
    usePreferencesStore.setState({ singleKeyShortcuts: true, shortcutKeys: {} });
    useViewStore.setState({ screen: 'inbox', nav: { kind: 'repo', repo: 'acme/frontend' }, filters: NO_FILTERS, query: '', scope: 'view', selection: new Set(), focusedId: null, openId: null, failure: null, reminderDialog: null });
  });

  afterEach(() => setAnnouncer(null));

  describe('in the pane of an open thread that no list shows', () => {
    async function openUnlisted(overrides: Partial<Thread> = {}) {
      const user = userEvent.setup();
      render(
        <>
          <Harness />
          <ReminderDialog />
        </>
      );
      const found = thread({ id: 'z', title: 'Zeta', isDone: true, unread: false, ...overrides });
      act(() => {
        useInboxStore.setState({ openedThread: found });
        useViewStore.setState({ openId: 'z' });
      });
      act(() => screen.getByRole('region', { name: 'Conversation' }).focus());
      return user;
    }

    it('should open the reminder dialog with H and keep it open', async () => {
      const user = await openUnlisted();

      await user.keyboard('h');
      await act(async () => undefined);

      expect(screen.getByRole('dialog', { name: 'Set reminder' })).toHaveTextContent('Zeta');
    });

    it('should bookmark with B, and remove the bookmark with Shift+B once the thread is in the snapshot', async () => {
      const user = await openUnlisted();

      await user.keyboard('b');
      act(() => useInboxStore.setState({ threads: [...useInboxStore.getState().threads, thread({ id: 'z', title: 'Zeta', isDone: true, bookmarked: true })] }));
      await user.keyboard('{Shift>}b{/Shift}');

      expect(actions()).toEqual([
        ['bookmark', ['z']],
        ['unbookmark', ['z']],
      ]);
    });

    it.each(['e', 'r', '{Shift>}r{/Shift}', 'm', 'x'])('should do nothing with %s', async (key) => {
      const user = await openUnlisted();

      await user.keyboard(key);

      expect(actions()).toEqual([]);
      expect(useViewStore.getState().selection.size).toBe(0);
    });

    it.each([
      { name: 'o', command: 'open_on_github', press: (user: ReturnType<typeof userEvent.setup>) => user.keyboard('o') },
      { name: 'Copy link', command: 'copy_github_link', press: (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Meta>}{Shift>}c{/Shift}{/Meta}') },
    ])('should send $name to Rust', async ({ command, press }) => {
      const sent = vi.fn();
      installTauriMocks({ [command]: sent });
      vi.mocked(platform).mockReturnValue('macos');
      const user = await openUnlisted();

      await press(user);

      await vi.waitFor(() => expect(sent).toHaveBeenCalledWith({ threadId: 'z', target: { kind: 'thread', newSince: null } }));
    });
  });

  describe('N', () => {
    function holdNewThread() {
      useInboxStore.setState({ incoming: [...useInboxStore.getState().threads, thread({ id: 'c', title: 'Gamma', updatedAt: '2026-06-02T12:00:00Z' })] });
    }

    it('should load the held items and focus the first new Inbox row', async () => {
      const user = userEvent.setup();
      render(<Harness />);
      holdNewThread();

      await user.keyboard('n');

      expect(useViewStore.getState().nav).toEqual({ kind: 'inbox' });
      expect(useInboxStore.getState().newItemCount()).toBe(0);
      await vi.waitFor(() => expect(screen.getByRole('row', { name: /Gamma/ })).toHaveFocus());
    });

    it('should do nothing while single-key shortcuts are off', async () => {
      const user = userEvent.setup();
      usePreferencesStore.setState({ singleKeyShortcuts: false });
      render(<Harness />);
      holdNewThread();

      await user.keyboard('n');

      expect(useInboxStore.getState().newItemCount()).toBe(1);
      expect(useViewStore.getState().nav).toEqual({ kind: 'repo', repo: 'acme/frontend' });
    });

    it('should load the held posts, not the held notifications, on the news screen', async () => {
      const user = userEvent.setup();
      installTauriMocks({ mark_news_seen: () => undefined });
      useViewStore.setState({ screen: 'news' });
      useNewsStore.setState({
        posts: [],
        incoming: [{ guid: 'fresh', source: 'changelog', title: 'Fresh post', url: 'https://github.blog/changelog/fresh', publishedAt: '2026-06-02T12:00:00Z', kind: null, labels: [], read: false, bookmarked: false, done: false }],
        loaded: true,
      });
      render(<Harness />);
      holdNewThread();

      await user.keyboard('n');

      expect(useNewsStore.getState().newPostGuids()).toEqual([]);
      expect(useInboxStore.getState().newItemCount()).toBe(1);
    });

    it('should clear a Source filter that would hide the held post, and keep the read filter', async () => {
      const user = userEvent.setup();
      installTauriMocks({ mark_news_seen: () => undefined });
      useViewStore.setState({ screen: 'news' });
      useViewStore.getState().setNewsFilters({ sources: ['blog'], readStates: ['unread'], labels: ['Copilot'] });
      useNewsStore.setState({
        posts: [],
        incoming: [{ guid: 'fresh', source: 'changelog', title: 'Fresh post', url: 'https://github.blog/changelog/fresh', publishedAt: '2026-06-02T12:00:00Z', kind: null, labels: [], read: false, bookmarked: false, done: false }],
        loaded: true,
      });
      render(<Harness />);

      await user.keyboard('n');

      expect(useViewStore.getState().news.filters).toEqual({ sources: [], readStates: ['unread'], labels: [] });
    });

    it('should do nothing when nothing is held', async () => {
      const user = userEvent.setup();
      render(<Harness />);

      await user.keyboard('n');

      expect(useViewStore.getState().nav).toEqual({ kind: 'repo', repo: 'acme/frontend' });
    });
  });

  describe('the command palette chord', () => {
    const paletteOpen = () => useViewStore.getState().paletteOpen;

    beforeEach(() => useViewStore.setState({ paletteOpen: false }));

    it.each([
      { from: 'a text field', singleKeyShortcuts: true, screen: 'inbox' as const, opens: true },
      { from: 'a text field with shortcuts off', singleKeyShortcuts: false, screen: 'inbox' as const, opens: false },
      { from: 'Settings', singleKeyShortcuts: true, screen: 'settings' as const, opens: false },
    ])('should open from $from: $opens', ({ singleKeyShortcuts, screen: current, opens }) => {
      usePreferencesStore.setState({ singleKeyShortcuts });
      useViewStore.setState({ screen: current });
      render(
        <>
          <Harness />
          <input aria-label="Field" />
        </>
      );

      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Field' }), { key: 'k', ctrlKey: true });

      expect(paletteOpen()).toBe(opens);
    });

    it.each(['the dialog', 'the body'])('should not open over a dialog with focus on %s', (focused) => {
      render(
        <>
          <Harness />
          <div role="dialog" aria-label="Other">
            <button type="button">Inside</button>
          </div>
        </>
      );
      const target = focused === 'the body' ? document.body : screen.getByRole('button', { name: 'Inside' });

      fireEvent.keyDown(target, { key: 'k', ctrlKey: true });

      expect(paletteOpen()).toBe(false);
    });

    it('should not open again from a held key', () => {
      render(<Harness />);

      fireEvent.keyDown(document.body, { key: 'k', ctrlKey: true, repeat: true });

      expect(paletteOpen()).toBe(false);
    });
  });

  it('should run a shortcut with Alt from the page but not from a text field, where it types a character', () => {
    usePreferencesStore.setState({ shortcutKeys: { goToInbox: 'Alt+J', goToNews: 'Mod+Alt+J' } });
    useViewStore.setState({ screen: 'settings' });
    render(
      <>
        <Harness />
        <input aria-label="Field" />
      </>
    );
    const field = screen.getByRole('textbox', { name: 'Field' });

    fireEvent.keyDown(field, { key: 'j', keyCode: 74, altKey: true });
    fireEvent.keyDown(field, { key: 'j', keyCode: 74, altKey: true, ctrlKey: true });
    expect(useViewStore.getState().screen).toBe('settings');

    fireEvent.keyDown(document.body, { key: 'j', keyCode: 74, altKey: true });
    expect(useViewStore.getState().screen).toBe('inbox');
  });

  describe('a field that records a shortcut', () => {
    it.each([
      { field: 'a text field', records: false, ends: 'inbox' },
      { field: 'a field that records a shortcut', records: true, ends: 'settings' },
    ])('should leave a Mod shortcut pressed in $field on screen: $ends', ({ records, ends }) => {
      usePreferencesStore.setState({ shortcutKeys: { goToInbox: 'Mod+J' } });
      useViewStore.setState({ screen: 'settings' });
      render(
        <>
          <Harness />
          <input aria-label="Field" data-records-keys={records ? '' : undefined} />
        </>
      );

      fireEvent.keyDown(screen.getByRole('textbox', { name: 'Field' }), { key: 'j', ctrlKey: true });

      expect(useViewStore.getState().screen).toBe(ends);
    });
  });

  describe('the Settings chord', () => {
    it.each([
      { from: 'the inbox', screen: 'inbox' as const, singleKeyShortcuts: true, opens: 1 },
      { from: 'the news', screen: 'news' as const, singleKeyShortcuts: true, opens: 1 },
      { from: 'the inbox with shortcuts off', screen: 'inbox' as const, singleKeyShortcuts: false, opens: 0 },
    ])('should open Settings from $from: $opens', ({ screen: current, singleKeyShortcuts, opens }) => {
      usePreferencesStore.setState({ singleKeyShortcuts });
      useViewStore.setState({ screen: current });
      render(<Harness />);

      fireEvent.keyDown(document.body, { key: ',', ctrlKey: true });

      expect(onOpenSettings).toHaveBeenCalledTimes(opens);
    });

    it('should not open Settings over a dialog with focus on the body', () => {
      render(
        <>
          <Harness />
          <div role="dialog" aria-label="Other" />
        </>
      );

      fireEvent.keyDown(document.body, { key: ',', ctrlKey: true });

      expect(onOpenSettings).not.toHaveBeenCalled();
    });
  });

  describe('screen navigation', () => {
    it.each([
      ['gn', 'news', 'inbox'],
      ['gb', 'inbox', 'news'],
      ['gn', 'settings', 'inbox'],
      ['gb', 'settings', 'news'],
    ] as const)('should navigate with %s from %s to %s', async (keys, initialScreen, expectedScreen) => {
      const user = userEvent.setup();
      installTauriMocks({ mark_news_seen: () => {} });
      useViewStore.setState({ screen: initialScreen });
      render(<Harness />);

      await user.keyboard(keys);

      expect(useViewStore.getState().screen).toBe(expectedScreen);
    });

    it('should ignore screen sequences while keyboard shortcuts are off', async () => {
      const user = userEvent.setup();
      usePreferencesStore.setState({ singleKeyShortcuts: false });
      render(<Harness />);

      await user.keyboard('gb');

      expect(useViewStore.getState().screen).toBe('inbox');
    });

    it('should keep waiting for the second key with no time limit', () => {
      vi.useFakeTimers();
      try {
        installTauriMocks({ mark_news_seen: () => {} });
        render(<Harness />);

        fireEvent.keyDown(document, { key: 'g' });
        act(() => vi.advanceTimersByTime(60_000));
        expect(screen.getByText(/was pressed. Waiting for the next key/)).toBeInTheDocument();
        fireEvent.keyDown(document, { key: 'b' });

        expect(useViewStore.getState().screen).toBe('news');
      } finally {
        vi.useRealTimers();
      }
    });

    it.each([
      ['the close button', () => fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))],
      ['leaving the window', () => fireEvent.blur(window)],
    ])('should cancel the sequence with %s', (_name, cancel) => {
      vi.useFakeTimers();
      try {
        render(<Harness />);
        fireEvent.keyDown(document, { key: 'g' });
        act(() => vi.advanceTimersByTime(200));

        act(cancel);
        fireEvent.keyDown(document, { key: 'b' });

        expect(screen.queryByText(/was pressed. Waiting for the next key/)).not.toBeInTheDocument();
        expect(useViewStore.getState().screen).toBe('inbox');
      } finally {
        vi.useRealTimers();
      }
    });

    it('should cancel the sequence with Escape and keep the selection', async () => {
      const user = userEvent.setup();
      useViewStore.setState({ selection: new Set(['a']) });
      render(<Harness />);
      focusRow('Alpha');

      await user.keyboard('g{Escape}b');

      expect(useViewStore.getState().selection).toEqual(new Set(['a']));
      expect(useViewStore.getState().screen).toBe('inbox');
    });
  });

  // Alpha is unread and not bookmarked, Beta is read and bookmarked: each key does the same thing whatever the state.
  it.each([
    ['e', 'Alpha', 'done'],
    ['r', 'Alpha', 'read'],
    ['r', 'Beta', 'read'],
    ['{Shift>}R{/Shift}', 'Alpha', 'unread'],
    ['{Shift>}R{/Shift}', 'Beta', 'unread'],
    ['b', 'Alpha', 'bookmark'],
    ['b', 'Beta', 'bookmark'],
    ['{Shift>}B{/Shift}', 'Alpha', 'unbookmark'],
    ['{Shift>}B{/Shift}', 'Beta', 'unbookmark'],
    ['m', 'Alpha', 'unsubscribe'],
    ['{Shift>}M{/Shift}', 'Alpha', 'subscribe'],
    ['{Shift>}M{/Shift}', 'Beta', 'subscribe'],
  ])('should apply the action for %s on %s', async (keys, title, kind) => {
    const user = userEvent.setup();
    render(<Harness />);
    focusRow(title);

    await user.keyboard(keys);

    expect(actions()).toEqual([[kind, [title === 'Alpha' ? 'a' : 'b']]]);
  });

  describe('on the news screen', () => {
    const setRead = vi.fn();
    const markDone = vi.fn();

    function NewsHarness() {
      useKeyboardShortcuts({ onOpenSettings, onShowShortcuts });
      return (
        <>
          <nav data-pane="navigation">
            <NewsNav />
          </nav>
          <section id="news-list" data-pane="list" tabIndex={-1} aria-label="News posts">
            <NewsList />
          </section>
          <section id="news-post-pane" data-pane="content" tabIndex={-1} aria-label="News post" />
        </>
      );
    }

    beforeEach(() => {
      setRead.mockReset();
      markDone.mockReset();
      installTauriMocks({ set_news_read: (args) => setRead(args), mark_news_done: (args) => markDone(args) });
      useNewsStore.setState({
        posts: [{ guid: 'p1', source: 'changelog', title: 'Runner update', url: 'https://github.blog/changelog/p1', publishedAt: new Date().toISOString(), kind: 'Improvement', labels: ['Actions'], read: false, bookmarked: false, done: false }],
        loaded: true,
      });
      useViewStore.setState({ screen: 'news' });
      useViewStore.getState().setNewsScope(null);
      useViewStore.getState().setNewsSelection(new Set());
      useViewStore.getState().setNewsOpenId(null);
    });

    it('should close the open post with Escape in its pane and leave the open thread alone', async () => {
      const user = userEvent.setup();
      useViewStore.setState({ openId: 'a' });
      useViewStore.getState().setNewsOpenId('p1');
      render(<NewsHarness />);
      act(() => screen.getByRole('region', { name: 'News post' }).focus());

      await user.keyboard('{Escape}');

      expect(useViewStore.getState().news.openId).toBeNull();
      expect(useViewStore.getState().openId).toBe('a');
      await vi.waitFor(() => expect(screen.getByRole('row', { name: /Runner update/ })).toHaveFocus());
    });

    it('should mark the focused post as read with r', async () => {
      const user = userEvent.setup();
      render(<NewsHarness />);
      act(() => screen.getByRole('row', { name: /Runner update/ }).focus());

      await user.keyboard('r');

      expect(setRead).toHaveBeenCalledWith({ guids: ['p1'], read: true });
    });

    it("should bring back the open Done post's bookmark with b after Shift+B took the post out of every list", async () => {
      const user = userEvent.setup();
      const setBookmarked = vi.fn();
      installTauriMocks({ set_news_bookmarked: (args) => setBookmarked(args) });
      useNewsStore.setState((state) => ({ posts: state.posts.map((post) => ({ ...post, read: true, bookmarked: true, done: true })) }));
      useViewStore.getState().openNewsList('bookmarked');
      useViewStore.getState().setNewsOpenId('p1');
      render(<NewsHarness />);
      act(() => screen.getByRole('region', { name: 'News post' }).focus());

      await user.keyboard('{Shift>}B{/Shift}');
      await user.keyboard('b');

      expect(setBookmarked.mock.calls).toEqual([[{ guids: ['p1'], bookmarked: false }], [{ guids: ['p1'], bookmarked: true }]]);
    });

    it('should mark the focused post as done with e and leave the inbox selection and its threads alone', async () => {
      const user = userEvent.setup();
      useViewStore.setState({ selection: new Set(['a']), focusedId: 'a', openId: 'a' });
      render(<NewsHarness />);
      act(() => screen.getByRole('row', { name: /Runner update/ }).focus());

      await user.keyboard('e');

      expect(markDone).toHaveBeenCalledWith({ guids: ['p1'] });
      expect(actions()).toEqual([]);
      expect(useViewStore.getState().selection).toEqual(new Set(['a']));
    });

    it('should focus the news tree on the primary modifier and 1', async () => {
      const user = userEvent.setup();
      vi.mocked(platform).mockReturnValue('macos');
      render(<NewsHarness />);
      act(() => screen.getByRole('row', { name: /Runner update/ }).focus());

      await user.keyboard('{Meta>}1{/Meta}');

      expect(screen.getByRole('treeitem', { name: /All posts/ })).toHaveFocus();
    });
  });

  it.each(['e', 'r', 'b', 'm', 'x', '1', '/', '?'])('should ignore %s while Settings shows', async (key) => {
    const user = userEvent.setup();
    useViewStore.setState({ screen: 'settings' });
    render(<Harness />);
    focusRow('Alpha');

    await user.keyboard(key);

    expect(actions()).toEqual([]);
    expect(onShowShortcuts).not.toHaveBeenCalled();
    expect(useViewStore.getState().selection.size).toBe(0);
  });

  it.each(['e', 'x', 'n'])('should do nothing for Shift with %s', async (key) => {
    const user = userEvent.setup();
    useInboxStore.setState({ incoming: [...useInboxStore.getState().threads, thread({ id: 'c', title: 'Gamma', updatedAt: '2026-06-02T12:00:00Z' })] });
    render(<Harness />);
    focusRow('Alpha');

    await user.keyboard(`{Shift>}${key}{/Shift}`);

    expect(actions()).toEqual([]);
    expect(useViewStore.getState().selection.size).toBe(0);
    expect(useInboxStore.getState().newItemCount()).toBe(1);
  });

  it('should mark as read when Caps Lock sends R without Shift', () => {
    render(<Harness />);
    focusRow('Alpha');

    fireEvent.keyDown(screen.getByRole('row', { name: /Alpha/ }), { key: 'R', shiftKey: false });

    expect(actions()).toEqual([['read', ['a']]]);
  });

  it.each([
    ['e', 'done'],
    ['r', 'read'],
    ['{Shift>}R{/Shift}', 'unread'],
    ['b', 'bookmark'],
    ['{Shift>}B{/Shift}', 'unbookmark'],
    ['m', 'unsubscribe'],
    ['{Shift>}M{/Shift}', 'subscribe'],
  ])('should apply %s to every selected thread instead of the focused one', async (keys, kind) => {
    const user = userEvent.setup();
    useInboxStore.setState({ threads: [...useInboxStore.getState().threads, thread({ id: 'c', title: 'Gamma', updatedAt: '2026-04-01T12:00:00Z' })] });
    useViewStore.setState({ selection: new Set(['a', 'c']) });
    render(<Harness />);
    focusRow('Beta');

    await user.keyboard(keys);

    expect(actions()).toEqual([[kind, ['a', 'c']]]);
  });

  it('should apply a key to the selection when no row has focus and no thread is open', async () => {
    const user = userEvent.setup();
    useViewStore.setState({ selection: new Set(['b']) });
    render(<Harness />);

    await user.keyboard('e');

    expect(actions()).toEqual([['done', ['b']]]);
  });

  it('should act on the open thread when no row has focus', async () => {
    const user = userEvent.setup();
    useViewStore.setState({ openId: 'b' });
    render(<Harness />);

    await user.keyboard('e');

    expect(actions()).toEqual([['done', ['b']]]);
  });

  it.each([
    { keys: 'e', expected: [['done', ['a']]], opened: [] },
    { keys: 'o', expected: [], opened: ['a'] },
  ])('should act with $keys on the open thread, not the highlighted row or the selection, while focus is in the conversation pane', async ({ keys, expected, opened }) => {
    const user = userEvent.setup();
    const openOnGithub = vi.fn();
    installTauriMocks({ open_on_github: openOnGithub });
    useViewStore.setState({ openId: 'a', focusedId: 'b', selection: new Set(['b']) });
    render(<Harness />);
    act(() => screen.getByRole('region', { name: 'Conversation' }).focus());

    await user.keyboard(keys);

    expect(actions()).toEqual(expected);
    expect(openOnGithub.mock.calls.map(([args]) => args.threadId)).toEqual(opened);
  });

  it('should ignore an open thread that is not in the list', async () => {
    const user = userEvent.setup();
    useViewStore.setState({ openId: 'elsewhere' });
    render(<Harness />);

    await user.keyboard('e');

    expect(applyAction).not.toHaveBeenCalled();
  });

  it.each([
    ['e', "Can't mark as done while you're offline."],
    ['r', "Can't mark as read while you're offline."],
    ['m', "Can't unsubscribe while you're offline."],
    ['{Shift>}M{/Shift}', "Can't subscribe while you're offline."],
  ])('should announce which action is held back and not run it for %s while offline', async (key, expected) => {
    setReportedOnline(false);
    const user = userEvent.setup();
    const messages: string[] = [];
    setAnnouncer((message) => messages.push(message));
    useSyncStore.setState({ syncStatus: { state: 'offline', lastUpdatedAt: null, firstSyncLeft: null } });
    render(<Harness />);
    focusRow('Alpha');

    await user.keyboard(key);

    expect(applyAction).not.toHaveBeenCalled();
    expect(messages).toEqual([expected]);
  });

  it('should name the rate limit when a shortcut is held back by it', async () => {
    const user = userEvent.setup();
    const messages: string[] = [];
    setAnnouncer((message) => messages.push(message));
    useSyncStore.setState({ syncStatus: { state: 'rateLimited', resumeAt: new Date(Date.now() + 60_000).toISOString(), lastUpdatedAt: null, firstSyncLeft: null } });
    render(<Harness />);
    focusRow('Alpha');

    await user.keyboard('e');

    expect(applyAction).not.toHaveBeenCalled();
    expect(messages).toEqual(["Can't mark as done while GitHub's rate limit is reached."]);
  });

  it('should say that a row has nothing to unsubscribe from', async () => {
    const user = userEvent.setup();
    const messages: string[] = [];
    setAnnouncer((message) => messages.push(message));
    useInboxStore.setState({ threads: [thread({ id: 'a', title: 'Alpha', canUnsubscribe: false })] });
    render(<Harness />);
    focusRow('Alpha');

    await user.keyboard('m');

    expect(messages).toContain('Nothing to unsubscribe from.');
    expect(applyAction).not.toHaveBeenCalled();
  });

  it.each(['{Shift>}R{/Shift}', 'b', '{Shift>}B{/Shift}'])('should still run %s while offline', async (key) => {
    const user = userEvent.setup();
    useSyncStore.setState({ syncStatus: { state: 'offline', lastUpdatedAt: null, firstSyncLeft: null } });
    render(<Harness />);
    focusRow('Alpha');

    await user.keyboard(key);

    expect(applyAction).toHaveBeenCalledOnce();
  });

  it('should still toggle the selection with x while offline', async () => {
    const user = userEvent.setup();
    const messages: string[] = [];
    setAnnouncer((message) => messages.push(message));
    useSyncStore.setState({ syncStatus: { state: 'offline', lastUpdatedAt: null, firstSyncLeft: null } });
    render(<Harness />);
    focusRow('Alpha');

    await user.keyboard('x');

    expect(messages).toEqual(['1 selected']);
  });

  it('should open the focused thread on GitHub with o', async () => {
    const user = userEvent.setup();
    const openOnGithub = vi.fn();
    installTauriMocks({ open_on_github: openOnGithub });
    render(<Harness />);
    focusRow('Beta');

    await user.keyboard('o');

    expect(openOnGithub).toHaveBeenCalledWith({ threadId: 'b', target: { kind: 'thread', newSince: null } });
  });

  it('should open every selected thread on GitHub with o', async () => {
    const user = userEvent.setup();
    const openOnGithub = vi.fn();
    installTauriMocks({ open_on_github: openOnGithub });
    useViewStore.setState({ selection: new Set(['a', 'b']) });
    render(<Harness />);
    focusRow('Beta');

    await user.keyboard('o');

    expect(openOnGithub).toHaveBeenCalledTimes(2);
    expect(openOnGithub).toHaveBeenCalledWith({ threadId: 'a', target: { kind: 'thread', newSince: null } });
    expect(openOnGithub).toHaveBeenCalledWith({ threadId: 'b', target: { kind: 'thread', newSince: null } });
  });

  it('should toggle the focused thread in the selection and announce the count with x', async () => {
    const user = userEvent.setup();
    const messages: string[] = [];
    setAnnouncer((message) => messages.push(message));
    render(<Harness />);
    focusRow('Alpha');

    await user.keyboard('x');
    expect([...useViewStore.getState().selection]).toEqual(['a']);
    await user.keyboard('x');

    expect(useViewStore.getState().selection.size).toBe(0);
    expect(messages).toEqual(['1 selected', 'Selection cleared']);
  });

  it('should focus the search field with /', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    focusRow('Alpha');

    await user.keyboard('/');

    expect(screen.getByRole('textbox', { name: 'Search titles and numbers' })).toHaveFocus();
    expect(useViewStore.getState().query).toBe('');
  });

  it('should open the shortcuts dialog with ?', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    focusRow('Alpha');

    await user.keyboard('?');

    expect(onShowShortcuts).toHaveBeenCalledWith(screen.getByRole('row', { name: /Alpha/ }));
  });

  it('should take no shortcut but the screen sequence on Settings', async () => {
    const user = userEvent.setup();
    useViewStore.setState({ screen: 'settings' });
    render(<Harness />);

    await user.keyboard('?r');

    expect(onShowShortcuts).not.toHaveBeenCalled();
    expect(actions()).toEqual([]);
  });

  it('should open the filter menu with Shift+S but not with a plain s', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    focusRow('Alpha');

    await user.keyboard('s');
    expect(screen.queryByRole('group', { name: 'Status' })).not.toBeInTheDocument();

    await user.keyboard('{Shift>}s{/Shift}');
    expect(await screen.findByRole('group', { name: 'Status' })).toBeInTheDocument();
  });

  it('should ignore every shortcut while focus is in the search field', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole('textbox', { name: 'Search titles and numbers' }));
    useViewStore.setState({ focusedId: 'a' });

    await user.keyboard('ersmox?/gb');

    expect(applyAction).not.toHaveBeenCalled();
    expect(onShowShortcuts).not.toHaveBeenCalled();
    expect(useViewStore.getState().query).toBe('ersmox?/gb');
  });

  describe('the pane keys', () => {
    it.each<[string, 'linux' | 'windows' | 'macos', string]>([
      ['Ctrl+2 on Linux', 'linux', '{Control>}2{/Control}'],
      ['Ctrl+2 on Windows', 'windows', '{Control>}2{/Control}'],
      ['Cmd+2 on macOS', 'macos', '{Meta>}2{/Meta}'],
    ])('should move focus from the search field to the list with %s', async (_, os, keys) => {
      vi.mocked(platform).mockReturnValue(os);
      const user = userEvent.setup();
      render(<Harness />);
      await user.click(screen.getByRole('textbox', { name: 'Search titles and numbers' }));

      await user.keyboard(keys);

      expect(screen.getByRole('row', { name: /Alpha/ })).toHaveFocus();
    });
  });

  it('should copy the link o opens for the focused thread with Cmd+Shift+C on macOS', async () => {
    vi.mocked(platform).mockReturnValue('macos');
    const user = userEvent.setup();
    const messages: string[] = [];
    setAnnouncer((message) => messages.push(message));
    const copyGithubLink = vi.fn();
    installTauriMocks({ copy_github_link: copyGithubLink });
    render(<Harness />);
    focusRow('Beta');

    await user.keyboard('{Meta>}{Shift>}C{/Shift}{/Meta}');

    expect(copyGithubLink).toHaveBeenCalledWith({ threadId: 'b', target: { kind: 'thread', newSince: null } });
    await vi.waitFor(() => expect(messages).toEqual(['Link copied']));
  });

  describe("while a tree item has focus and Primer's tree type-ahead takes printable keys", () => {
    function renderWithTree() {
      render(
        <>
          <nav aria-label="Inbox navigation" data-pane="navigation">
            <TreeView aria-label="Inbox">
              <TreeView.Item id="attention" current>
                Need attention
              </TreeView.Item>
              <TreeView.Item id="elsewhere">Elsewhere</TreeView.Item>
            </TreeView>
          </nav>
          <section id="thread-list" data-pane="list">
            <Harness />
          </section>
        </>
      );
      act(() => screen.getByRole('treeitem', { name: 'Need attention' }).focus());
    }

    it('should move focus to the list with Ctrl+2', async () => {
      const user = userEvent.setup();
      renderWithTree();

      await user.keyboard('{Control>}2{/Control}');

      expect(screen.getByRole('row', { name: /Alpha/ })).toHaveFocus();
    });

    it('should focus the search field with /', async () => {
      const user = userEvent.setup();
      renderWithTree();

      await user.keyboard('/');

      expect(screen.getByRole('textbox', { name: 'Search titles and numbers' })).toHaveFocus();
    });

    it('should open the filter menu with Shift+S', async () => {
      const user = userEvent.setup();
      renderWithTree();

      await user.keyboard('{Shift>}s{/Shift}');

      expect(await screen.findByRole('group', { name: 'Status' })).toBeInTheDocument();
    });

    it('should open the shortcuts dialog with ?', async () => {
      const user = userEvent.setup();
      renderWithTree();

      await user.keyboard('?');

      expect(onShowShortcuts).toHaveBeenCalledTimes(1);
    });

    it('should load the held items with N', async () => {
      const user = userEvent.setup();
      renderWithTree();
      act(() => useInboxStore.setState({ incoming: [...useInboxStore.getState().threads, thread({ id: 'c', title: 'Gamma', updatedAt: '2026-06-02T12:00:00Z' })] }));

      await user.keyboard('n');

      expect(useInboxStore.getState().newItemCount()).toBe(0);
      await vi.waitFor(() => expect(screen.getByRole('row', { name: /Gamma/ })).toHaveFocus());
    });

    it('should leave N to the type-ahead when nothing is held', async () => {
      const user = userEvent.setup();
      renderWithTree();
      act(() => screen.getByRole('treeitem', { name: 'Elsewhere' }).focus());

      await user.keyboard('n');

      expect(screen.getByRole('treeitem', { name: 'Need attention' })).toHaveFocus();
    });

    it('should leave a letter such as e to the type-ahead instead of running a triage action', async () => {
      const user = userEvent.setup();
      useViewStore.setState({ openId: 'a' });
      renderWithTree();

      await user.keyboard('e');

      expect(applyAction).not.toHaveBeenCalled();
      expect(screen.getByRole('treeitem', { name: 'Elsewhere' })).toHaveFocus();
    });

    it.each([
      ['{Shift>}R{/Shift}', 'unread'],
      ['{Shift>}B{/Shift}', 'unbookmark'],
    ])('should let %s through the capture-phase keys to a focused row', async (keys, kind) => {
      const user = userEvent.setup();
      renderWithTree();
      focusRow('Alpha');

      await user.keyboard(keys);

      expect(actions()).toEqual([[kind, ['a']]]);
    });
  });

  it.each([
    ['Meta', '{Meta>}e{/Meta}'],
    ['Ctrl', '{Control>}e{/Control}'],
    ['Alt', '{Alt>}e{/Alt}'],
  ])('should ignore a shortcut pressed with %s', async (_name, keys) => {
    const user = userEvent.setup();
    render(<Harness />);
    focusRow('Alpha');

    await user.keyboard(keys);

    expect(applyAction).not.toHaveBeenCalled();
  });

  describe('Escape in the content pane', () => {
    function PaneHarness({ children }: { children: ReactNode }) {
      useKeyboardShortcuts({ onOpenSettings, onShowShortcuts });
      return (
        <>
          <section id="thread-list" data-pane="list">
            <ThreadList />
          </section>
          <section id="conversation-pane" data-pane="content" tabIndex={-1} aria-label="Conversation">
            {children}
          </section>
        </>
      );
    }

    it('should close the thread from a button inside it, keep the selection, and focus its row', async () => {
      const user = userEvent.setup();
      useViewStore.setState({ openId: 'b', focusedId: 'a', selection: new Set(['a']) });
      render(
        <PaneHarness>
          <button type="button">Show all</button>
        </PaneHarness>
      );
      act(() => screen.getByRole('button', { name: 'Show all' }).focus());

      await user.keyboard('{Escape}');

      expect(useViewStore.getState().openId).toBeNull();
      expect(useViewStore.getState().selection).toEqual(new Set(['a']));
      await vi.waitFor(() => expect(screen.getByRole('row', { name: /Beta/ })).toHaveFocus());
    });

    it('should leave the thread open when something on the page handles the key, even if it started listening later', async () => {
      const user = userEvent.setup();
      useViewStore.setState({ openId: 'b' });
      render(<PaneHarness>{null}</PaneHarness>);
      const closeTooltip = (event: KeyboardEvent) => event.preventDefault();
      document.addEventListener('keydown', closeTooltip);
      act(() => screen.getByRole('region', { name: 'Conversation' }).focus());

      await user.keyboard('{Escape}');
      document.removeEventListener('keydown', closeTooltip);

      expect(useViewStore.getState().openId).toBe('b');
    });
  });

  describe('keys the user chose', () => {
    it.each<[string, string]>([
      ['g Shift+N', 'g{Shift>}n{/Shift}'],
      ['g ?', 'g{Shift>}?{/Shift}'],
    ])('should run a navigation action on %s, with Shift pressed after g', async (key, presses) => {
      const user = userEvent.setup();
      installTauriMocks({ mark_news_seen: () => {} });
      usePreferencesStore.setState({ shortcutKeys: { goToNews: key } });
      render(<Harness />);

      await user.keyboard(presses);

      expect(useViewStore.getState().screen).toBe('news');
    });

    it('should run a thread action on a two-key shortcut, from a row and not on the second key alone', async () => {
      const user = userEvent.setup();
      usePreferencesStore.setState({ shortcutKeys: { done: 'g e' } });
      render(<Harness />);
      focusRow('Alpha');

      await user.keyboard('e');
      expect(actions()).toEqual([]);
      await user.keyboard('ge');

      expect(actions()).toEqual([['done', ['a']]]);
    });

    it('should treat a second key that completes no shortcut as a key of its own', async () => {
      const user = userEvent.setup();
      render(<Harness />);

      await user.keyboard('g?');

      expect(onShowShortcuts).toHaveBeenCalledOnce();
    });

    it('should run an action on its saved key and no longer on the default', async () => {
      const user = userEvent.setup();
      usePreferencesStore.setState({ shortcutKeys: { done: 'j' } });
      render(<Harness />);
      focusRow('Alpha');

      await user.keyboard('e');
      expect(actions()).toEqual([]);
      await user.keyboard('j');

      expect(actions()).toEqual([['done', ['a']]]);
    });
  });

  describe('the details drawer', () => {
    beforeEach(() => {
      useInboxStore.setState({ threads: [thread({ id: 'open', title: 'Open thread' }), thread({ id: 'other', title: 'Other thread' }), thread({ id: 'release', title: 'A release', subjectType: 'Release' })] });
      useViewStore.setState({ openId: 'open', detailsOpen: false });
    });

    const press = (key: string) => userEvent.keyboard(key);

    const focusConversation = () => act(() => screen.getByRole('region', { name: 'Conversation' }).focus());

    it('should show and hide the details of the open thread on d in the conversation pane, wherever the cursor is', async () => {
      useViewStore.setState({ focusedId: 'other' });
      render(<Harness />);
      focusConversation();

      await press('d');

      expect(useViewStore.getState()).toMatchObject({ openId: 'open', detailsOpen: true });

      await press('d');

      expect(useViewStore.getState().detailsOpen).toBe(false);
    });

    it.each(['Open thread', 'Other thread'])('should ignore d in the list, on the row "%s"', async (title) => {
      render(<Harness />);
      focusRow(title);

      await press('d');

      expect(useViewStore.getState()).toMatchObject({ openId: 'open', detailsOpen: false });
    });

    describe('with a two-key shortcut', () => {
      beforeEach(() => usePreferencesStore.setState({ shortcutKeys: { toggleDetails: 'g d' } }));

      /** The harness with a button in a dialog, which stands for the open drawer. */
      function renderWithDrawer() {
        render(
          <>
            <Harness />
            <div role="dialog" aria-label="Details">
              <button type="button">In the drawer</button>
            </div>
          </>
        );
      }

      const focusDrawer = () => act(() => screen.getByRole('button', { name: 'In the drawer' }).focus());

      it('should open from the conversation pane and close from the drawer', async () => {
        renderWithDrawer();
        focusConversation();

        await press('gd');
        expect(useViewStore.getState().detailsOpen).toBe(true);
        focusDrawer();
        await press('gd');

        expect(useViewStore.getState().detailsOpen).toBe(false);
      });

      it('should run no other shortcut in the drawer', async () => {
        installTauriMocks({ mark_news_seen: () => {} });
        useViewStore.setState({ detailsOpen: true });
        renderWithDrawer();
        focusDrawer();

        await press('gb');

        expect(useViewStore.getState()).toMatchObject({ screen: 'inbox', detailsOpen: true });
      });

      it('should do nothing in the list', async () => {
        render(<Harness />);
        focusRow('Open thread');

        await press('gd');

        expect(useViewStore.getState().detailsOpen).toBe(false);
      });
    });

    it('should ignore d while the open thread has no details', async () => {
      useViewStore.setState({ openId: 'release' });
      render(<Harness />);
      focusConversation();

      await press('d');

      expect(useViewStore.getState().detailsOpen).toBe(false);
    });
  });

  it('should keep the thread open on Escape in the list', async () => {
    const user = userEvent.setup();
    useViewStore.setState({ openId: 'b' });
    render(<Harness />);
    focusRow('Alpha');

    await user.keyboard('{Escape}');

    expect(useViewStore.getState().openId).toBe('b');
  });

  it.each([true, false])('should clear the selection with Escape and keep the query when single-key shortcuts are %s', async (enabled) => {
    const user = userEvent.setup();
    usePreferencesStore.setState({ singleKeyShortcuts: enabled });
    useViewStore.setState({ query: 'alp', selection: new Set(['a']) });
    render(<Harness />);
    focusRow('Alpha');

    await user.keyboard('{Escape}');

    expect(useViewStore.getState().selection.size).toBe(0);
    expect(useViewStore.getState().query).toBe('alp');
  });

  it.each(['e', 'r', 'b', 'm', 'o', 'x', '/', '?'])('should do nothing for %s when single-key shortcuts are off', async (key) => {
    const user = userEvent.setup();
    const openOnGithub = vi.fn();
    installTauriMocks({ open_on_github: openOnGithub });
    usePreferencesStore.setState({ singleKeyShortcuts: false });
    render(<Harness />);
    focusRow('Alpha');

    await user.keyboard(key);

    expect(applyAction).not.toHaveBeenCalled();
    expect(openOnGithub).not.toHaveBeenCalled();
    expect(onShowShortcuts).not.toHaveBeenCalled();
    expect(useViewStore.getState().selection.size).toBe(0);
    expect(screen.getByRole('row', { name: /Alpha/ })).toHaveFocus();
  });

  it('should ignore shortcuts typed inside a dialog', async () => {
    const user = userEvent.setup();
    render(
      <>
        <Harness />
        <div role="dialog" aria-label="Example">
          <button type="button">Inside</button>
        </div>
      </>
    );
    useViewStore.setState({ focusedId: 'a' });
    act(() => screen.getByRole('button', { name: 'Inside' }).focus());

    await user.keyboard('e?');

    expect(applyAction).not.toHaveBeenCalled();
    expect(onShowShortcuts).not.toHaveBeenCalled();
  });
});
