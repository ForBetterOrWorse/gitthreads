import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as announcer from '../components/live-region/announce';
import type { ActionOutcome } from '../ipc/bindings/ActionOutcome';
import type { AttentionCategory } from '../ipc/bindings/AttentionCategory';
import type { Inbox } from '../ipc/bindings/Inbox';
import type { InboxChangeSource } from '../ipc/bindings/InboxChangeSource';
import type { Thread } from '../ipc/bindings/Thread';
import { openItem } from '../inbox/open-item';
import { currentItems } from '../inbox/run-triage-action';
import { parseItemKey, resolveItem } from '../inbox/select-items';
import { emitMockEvent, installTauriMocks } from '../test/tauri-mocks';
import { useInboxStore, type TriageKind } from './inbox-store';
import { usePreferencesStore } from './preferences-store';
import { useViewStore } from './view-store';
import { useWindowFocusStore } from './window-focus-store';

const sync = { state: 'idle', lastUpdatedAt: null, firstSyncLeft: null } as const;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const ok = { threads: [], removedRowKeys: [] };

function attentionItem(category: AttentionCategory, unread = true): Thread['attention'][number] {
  return { category, events: [{ id: 'e', createdAt: '2026-01-02T00:00:00Z' }], latestEventAt: '2026-01-02T00:00:00Z', unread, teams: [] };
}

function makeThread(id: string, overrides: Partial<Thread> = {}): Thread {
  return {
    id,
    repoFullName: 'acme/web',
    orgLogin: 'acme',
    orgAvatarUrl: '',
    repoName: 'web',
    isPrivate: false,
    subjectType: 'Issue',
    title: id,
    number: 1,
    reason: 'subscribed',
    ownerType: 'organization',
    attention: [],
    isAuthor: false,
    advisoryId: null,
    deploymentRun: null,
    isFromViewerPr: false,
    ciOutcome: null,
    rowKey: id,
    notificationIds: [id],
    canUnsubscribe: true,
    failedWorkflows: [],
    workflowsNeedApproval: false,
    openedByBot: false,
    subjectState: null,
    isDraft: false,
    closeReason: null,
    unread: true,
    updatedAt: '2026-01-01T00:00:00Z',
    activityAt: '2026-01-01T00:00:00Z',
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

describe('inbox store', () => {
  beforeEach(() => {
    useInboxStore.setState(useInboxStore.getInitialState(), true);
    useViewStore.setState({ failure: null, screen: 'inbox', nav: { kind: 'inbox' }, openId: null, selection: new Set() });
    usePreferencesStore.setState({ singleKeyShortcuts: false });
    useWindowFocusStore.setState({ focused: true });
    vi.restoreAllMocks();
  });

  it('should apply pending patches and removals over the snapshot', () => {
    useInboxStore.setState({ threads: [makeThread('a'), makeThread('b'), makeThread('c')] });
    useInboxStore.getState().setPending('a', { unread: false });
    useInboxStore.getState().setPending('b', 'removed');

    expect(
      useInboxStore
        .getState()
        .visibleThreads()
        .map((thread) => [thread.id, thread.unread])
    ).toEqual([
      ['a', false],
      ['c', true],
    ]);

    useInboxStore.getState().clearPending('b');

    expect(useInboxStore.getState().visibleThreads()).toHaveLength(3);
  });

  it('should mark the inbox loaded once the first load settles, even when it fails', async () => {
    useInboxStore.setState({ loaded: false });
    installTauriMocks({
      get_inbox: () => {
        throw new Error('boom');
      },
    });
    await useInboxStore
      .getState()
      .load()
      .catch(() => undefined);
    expect(useInboxStore.getState().loaded).toBe(true);

    useInboxStore.setState({ loaded: false });
    installTauriMocks({ get_inbox: () => ({ threads: [makeThread('a')], sync, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }) });
    await useInboxStore.getState().load();
    expect(useInboxStore.getState().loaded).toBe(true);
    expect(useInboxStore.getState().threads).toHaveLength(1);
  });

  it('should keep the newer snapshot when two inbox reloads resolve in reverse order', async () => {
    const older = deferred<Inbox>();
    const newer = deferred<Inbox>();
    const answers = [older.promise, newer.promise];
    installTauriMocks({ get_inbox: () => answers.shift() ?? Promise.reject(new Error('unexpected get_inbox')) });
    await useInboxStore.getState().subscribe();

    await emitMockEvent('inbox-changed', { source: 'refresh' });
    await emitMockEvent('inbox-changed', { source: 'import' });
    newer.resolve({ threads: [makeThread('new')], sync, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } });
    await vi.waitFor(() => expect(useInboxStore.getState().threads.map((thread) => thread.id)).toEqual(['new']));
    older.resolve({ threads: [makeThread('old')], sync, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } });
    await new Promise((settled) => setTimeout(settled, 0));

    expect(useInboxStore.getState().threads.map((thread) => thread.id)).toEqual(['new']);
  });

  describe('holding a sync while the window is focused', () => {
    const shown = [makeThread('a'), makeThread('b')];
    const emitSync = (source: InboxChangeSource = 'sync') => emitMockEvent('inbox-changed', { source });
    const withAttention = (id: string, eventId: string) => makeThread(id, { attention: [{ ...attentionItem('security-alert'), events: [{ id: eventId, createdAt: '2026-01-02T00:00:00Z' }] }] });

    async function start(incoming: () => Thread[]) {
      installTauriMocks({ get_inbox: () => ({ threads: incoming(), sync, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }) });
      useInboxStore.setState({ threads: shown });
      await useInboxStore.getState().subscribe();
    }

    it('should keep threads and count new and changed list items in incoming', async () => {
      const incoming = [makeThread('a', { activityAt: '2026-02-01T00:00:00Z' }), makeThread('b'), makeThread('c'), makeThread('d'), withAttention('e', 'e1'), withAttention('f', 'e2')];
      await start(() => incoming);

      await emitSync();

      await vi.waitFor(() => expect(useInboxStore.getState().incoming).toEqual(incoming));
      expect(useInboxStore.getState().threads).toEqual(shown);
      expect(useInboxStore.getState().newItemCount()).toBe(5);
      expect(parseItemKey(useInboxStore.getState().newItemKeys()[0]).rowKey).toBe('a');
      expect(useInboxStore.getState().hasNewUpdates('c')).toBe(true);
      expect(useInboxStore.getState().hasNewUpdates('b')).toBe(false);
    });

    it('should show a new check status at once while it holds the other changes', async () => {
      const incoming = [makeThread('a', { checkStatus: 'failing', title: 'renamed', activityAt: '2026-02-01T00:00:00Z' }), makeThread('b')];
      await start(() => incoming);

      await emitSync();

      await vi.waitFor(() => expect(useInboxStore.getState().incoming).toEqual(incoming));
      expect(useInboxStore.getState().threads).toEqual([makeThread('a', { checkStatus: 'failing' }), makeThread('b')]);
    });

    it.each([
      ['marked as draft', false, true],
      ['marked ready for review', true, false],
    ])('should show a pull request %s without announcing an update', async (_change, wasDraft, isDraft) => {
      const announce = vi.spyOn(announcer, 'announce').mockImplementation(() => {});
      const pullRequest = makeThread('a', { subjectType: 'PullRequest', subjectState: 'open', isDraft: wasDraft, unread: false });
      const incoming = [{ ...pullRequest, isDraft, title: 'renamed', updatedAt: '2026-02-01T00:00:00Z' }, makeThread('b')];
      await start(() => incoming);
      useInboxStore.setState({ threads: [pullRequest, makeThread('b')] });

      await emitSync();

      await vi.waitFor(() => expect(useInboxStore.getState().incoming).toEqual(incoming));
      expect(useInboxStore.getState().threads).toEqual([{ ...pullRequest, isDraft }, makeThread('b')]);
      expect(useInboxStore.getState().newItemCount()).toBe(0);
      expect(announce).not.toHaveBeenCalled();
    });

    it('should hold a closed draft state until the close update is shown', async () => {
      const pullRequest = makeThread('a', { subjectType: 'PullRequest', subjectState: 'open', isDraft: true });
      const incoming = [{ ...pullRequest, subjectState: 'closed' as const, isDraft: false, activityAt: '2026-02-01T00:00:00Z' }, makeThread('b')];
      await start(() => incoming);
      useInboxStore.setState({ threads: [pullRequest, makeThread('b')] });

      await emitSync();

      await vi.waitFor(() => expect(useInboxStore.getState().incoming).toEqual(incoming));
      expect(useInboxStore.getState().threads[0]).toEqual(pullRequest);
      expect(useInboxStore.getState().newItemCount()).toBe(1);
    });

    describe('with a failed run on the shown row', () => {
      const failed = makeThread('a', { subjectType: 'PullRequest', subjectState: 'open', checkStatus: 'failing', updates: ['workflow-failed'], failedWorkflows: ['CI'], newSince: { time: '2025-12-31T00:00:00Z', headOid: null } });
      const settled: Partial<Thread> = { checkStatus: 'passing', unread: false, updates: [], failedWorkflows: [], newSince: null };

      async function rowAfterSync(incoming: Thread): Promise<Thread> {
        await start(() => [incoming]);
        useInboxStore.setState({ threads: [failed] });
        await emitSync();
        await vi.waitFor(() => expect(useInboxStore.getState().incoming).toEqual([incoming]));
        return useInboxStore.getState().threads[0];
      }

      it('should show the row read and without the failure once its checks pass', async () => {
        expect(await rowAfterSync({ ...failed, ...settled })).toEqual({ ...failed, ...settled });
      });

      it("should show the user's own merge, which brings no new activity", async () => {
        const merged = { ...failed, ...settled, checkStatus: null, subjectState: 'merged' as const, branchDeletable: true };

        expect(await rowAfterSync(merged)).toEqual(merged);
      });

      it('should change only the check status while a new comment is held', async () => {
        const commented = { ...failed, ...settled, unread: true, updates: ['commented' as const], activityAt: '2026-02-01T00:00:00Z' };

        expect(await rowAfterSync(commented)).toEqual({ ...failed, checkStatus: 'passing' });
        expect(useInboxStore.getState().newItemCount()).toBe(1);
      });
    });

    describe('with workflows that need approval', () => {
      const pullRequest = makeThread('a', { subjectType: 'PullRequest', subjectState: 'open', unread: true });
      const waiting = { ...pullRequest, workflowsNeedApproval: true };

      async function syncOver(shownRow: Thread, incoming: Thread) {
        await start(() => [incoming]);
        useInboxStore.setState({ threads: [shownRow] });
        await emitSync();
        await vi.waitFor(() => expect(useInboxStore.getState().incoming).toEqual([incoming]));
      }

      it('should hold a new wait as new activity, even one older than the row', async () => {
        await syncOver(pullRequest, waiting);

        expect(useInboxStore.getState().threads).toEqual([pullRequest]);
        expect(useInboxStore.getState().hasNewUpdates('a')).toBe(true);
      });

      it('should clear the wait at once when it ends', async () => {
        await syncOver(waiting, pullRequest);

        expect(useInboxStore.getState().threads).toEqual([pullRequest]);
        expect(useInboxStore.getState().newItemCount()).toBe(0);
      });

      it('should keep the wait on screen while a new comment is held', async () => {
        await syncOver(waiting, { ...pullRequest, updates: ['commented'], activityAt: '2026-02-01T00:00:00Z' });

        expect(useInboxStore.getState().threads).toEqual([waiting]);
      });

      it('should announce a wait that joins a row whose update was already announced', async () => {
        const announce = vi.spyOn(announcer, 'announce').mockImplementation(() => {});
        const commented: Thread = { ...pullRequest, updates: ['commented'], activityAt: '2026-02-01T00:00:00Z' };
        let next = commented;
        await start(() => [next]);
        useInboxStore.setState({ threads: [pullRequest] });
        await emitSync();
        await vi.waitFor(() => expect(announce).toHaveBeenCalledTimes(1));

        next = { ...commented, workflowsNeedApproval: true };
        await emitSync();

        await vi.waitFor(() => expect(announce).toHaveBeenCalledTimes(2));
      });
    });

    it('should keep one hold id while later syncs replace the held changes, and start another after they are shown', async () => {
      let next = [makeThread('a', { activityAt: '2026-02-01T00:00:00Z' }), makeThread('b')];
      await start(() => next);
      const before = useInboxStore.getState().holdId;

      await emitSync();
      await vi.waitFor(() => expect(useInboxStore.getState().incoming).toEqual(next));
      next = [makeThread('a', { activityAt: '2026-02-02T00:00:00Z' }), makeThread('b')];
      await emitSync();
      await vi.waitFor(() => expect(useInboxStore.getState().incoming).toEqual(next));
      expect(useInboxStore.getState().holdId).toBe(before + 1);

      useInboxStore.getState().showHeld();
      next = [makeThread('a', { activityAt: '2026-02-03T00:00:00Z' }), makeThread('b')];
      await emitSync();
      await vi.waitFor(() => expect(useInboxStore.getState().incoming).toEqual(next));
      expect(useInboxStore.getState().holdId).toBe(before + 2);
    });

    it('should hold a thread that returns to the list, such as a failing auto-done, until the held changes are shown', async () => {
      const returning = [makeThread('a'), makeThread('b'), makeThread('c')];
      await start(() => returning);
      useInboxStore.setState({ threads: [makeThread('a'), makeThread('b')] });

      await emitSync();

      await vi.waitFor(() => expect(useInboxStore.getState().incoming).toEqual(returning));
      expect(useInboxStore.getState().threads.map((thread) => thread.id)).toEqual(['a', 'b']);
      useInboxStore.getState().showHeld();
      expect(useInboxStore.getState().threads.map((thread) => thread.id)).toEqual(['a', 'b', 'c']);
    });

    it("should match a row to its held one when the pull request's own notification arrives first in the sync", async () => {
      const run = makeThread('run', { rowKey: 'acme/web#1', subjectType: 'PullRequest', checkStatus: 'running' });
      const own = { ...run, id: 'own', notificationIds: ['own', 'run'], checkStatus: 'failing' as const, activityAt: '2026-02-01T00:00:00Z' };
      await start(() => [own]);
      useInboxStore.setState({ threads: [run] });

      await emitSync();

      await vi.waitFor(() => expect(useInboxStore.getState().incoming).toEqual([own]));
      expect(useInboxStore.getState().threads).toEqual([{ ...run, checkStatus: 'failing' }]);
      expect(useInboxStore.getState().newItemKeys()).toEqual(['acme/web#1']);
    });

    it.each([
      ['a run that did not fail joining an unread row', [makeThread('a', { notificationIds: ['a', 'run'] }), makeThread('b')]],
      ['a new thread that arrives read', [...shown, makeThread('c', { unread: false })]],
      ['a thread only housekeeping touched, such as a label change', [makeThread('a', { updatedAt: '2026-02-01T00:00:00Z' }), makeThread('b')]],
      ['a thread whose update time did not move forward', [makeThread('a', { activityAt: '2025-12-01T00:00:00Z' }), makeThread('b')]],
    ])('should hold but not count %s', async (_case, incoming) => {
      const announce = vi.spyOn(announcer, 'announce').mockImplementation(() => {});
      await start(() => incoming);

      await emitSync();

      await vi.waitFor(() => expect(useInboxStore.getState().incoming).toEqual(incoming));
      expect(useInboxStore.getState().threads).toEqual(shown);
      expect(useInboxStore.getState().newItemCount()).toBe(0);
      expect(useInboxStore.getState().hasNewUpdates('a')).toBe(false);
      expect(announce).not.toHaveBeenCalled();
    });

    describe('with held changes that only take something away', () => {
      const newer = { activityAt: '2026-02-01T00:00:00Z', updatedAt: '2026-02-01T00:00:00Z' };

      async function syncFrom(before: Thread[], incoming: Thread[]) {
        await start(() => incoming);
        useInboxStore.setState({ threads: before });
        await emitSync();
        await vi.waitFor(() => expect(useInboxStore.getState().incoming).toEqual(incoming));
      }

      it('should show a thread read on GitHub as read, without counting or announcing its newer activity', async () => {
        const announce = vi.spyOn(announcer, 'announce').mockImplementation(() => {});

        await syncFrom([makeThread('a', { updates: ['commented'], newSince: { time: '2025-12-31T00:00:00Z', headOid: null } }), makeThread('b')], [makeThread('a', { unread: false, ...newer }), makeThread('b')]);

        expect(useInboxStore.getState().threads).toEqual([makeThread('a', { unread: false }), makeThread('b')]);
        expect(useInboxStore.getState().newItemCount()).toBe(0);
        expect(useInboxStore.getState().hasNewUpdates('a')).toBe(false);
        expect(announce).not.toHaveBeenCalled();
      });

      it('should remove a row that left the inbox and deselect it, while new activity on another row stays held', async () => {
        useViewStore.setState({ selection: new Set(['a', 'b']) });

        await syncFrom(shown, [makeThread('b', { title: 'renamed', ...newer })]);

        expect(useInboxStore.getState().threads).toEqual([makeThread('b')]);
        expect(useInboxStore.getState().newItemKeys()).toEqual(['b']);
        expect(useViewStore.getState().selection).toEqual(new Set(['b']));
      });

      it('should show a bookmarked thread that left the inbox as Done', async () => {
        const bookmarked = makeThread('a', { bookmarked: true });

        await syncFrom([bookmarked], [{ ...bookmarked, isDone: true, unread: false }]);

        expect(useInboxStore.getState().threads).toEqual([{ ...bookmarked, isDone: true, unread: false }]);
      });

      it('should remove an attention item that went away and show one that was read as read, while a new item stays held', async () => {
        const before = makeThread('a', { attention: [attentionItem('mention'), attentionItem('assign')] });

        await syncFrom([before], [{ ...before, attention: [attentionItem('assign', false), attentionItem('review-requested')] }]);

        expect(useInboxStore.getState().threads).toEqual([{ ...before, attention: [attentionItem('assign', false)] }]);
      });

      it.each([
        ['row that left the inbox', 'a', []],
        ['bookmarked row that is Done', 'a', [makeThread('a', { bookmarked: true, isDone: true })]],
        ['attention item that went away', 'a:mention', [makeThread('a', { bookmarked: true })]],
      ])('should keep an open %s until the reader opens something else', async (_case, openId, incoming) => {
        const before = [makeThread('a', { bookmarked: true, attention: [attentionItem('mention')] }), makeThread('b')];
        useViewStore.setState({ openId });

        await syncFrom(before, [...incoming, makeThread('b')]);
        const { threads } = useInboxStore.getState();
        expect(resolveItem(threads, openId)).not.toBeNull();
        expect(threads[0].isDone).toBe(false);

        useViewStore.getState().setOpenId('b');
        expect(useInboxStore.getState().threads).toEqual([...incoming, makeThread('b')]);
      });
    });

    it('should count an attention item whose events changed', async () => {
      useInboxStore.setState({ threads: [withAttention('a', 'e1')] });
      installTauriMocks({ get_inbox: () => ({ threads: [withAttention('a', 'e2')], sync, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }) });
      await useInboxStore.getState().subscribe();

      await emitSync();

      await vi.waitFor(() => expect(useInboxStore.getState().newItemCount()).toBe(1));
    });

    it('should apply incoming and clear it when the window is unfocused', async () => {
      useWindowFocusStore.setState({ focused: false });
      const incoming = [...shown, makeThread('c')];
      await start(() => incoming);

      await emitSync();

      await vi.waitFor(() => expect(useInboxStore.getState().threads).toEqual(incoming));
      expect(useInboxStore.getState().incoming).toBeNull();
    });

    it.each(['news', 'settings'] as const)('should apply a sync directly while the %s screen shows', async (screen) => {
      useViewStore.setState({ screen });
      const incoming = [...shown, makeThread('c')];
      await start(() => incoming);

      await emitSync();

      await vi.waitFor(() => expect(useInboxStore.getState().threads).toEqual(incoming));
      expect(useInboxStore.getState().incoming).toBeNull();
    });

    it.each(['import', 'firstSync', 'refresh'] as const)('should apply a %s change directly', async (source) => {
      const incoming = [...shown, makeThread('c')];
      await start(() => incoming);

      await emitSync(source);

      await vi.waitFor(() => expect(useInboxStore.getState().threads).toEqual(incoming));
      expect(useInboxStore.getState().incoming).toBeNull();
    });

    it('should apply held items when a later sync arrives unfocused', async () => {
      const incoming = [...shown, makeThread('c')];
      await start(() => incoming);
      await emitSync();
      await vi.waitFor(() => expect(useInboxStore.getState().incoming).not.toBeNull());

      useWindowFocusStore.setState({ focused: false });
      await emitSync();

      await vi.waitFor(() => expect(useInboxStore.getState().threads).toEqual(incoming));
      expect(useInboxStore.getState().incoming).toBeNull();
    });

    it('should show held threads and clear incoming', async () => {
      const incoming = [...shown, makeThread('c')];
      await start(() => incoming);
      await emitSync();
      await vi.waitFor(() => expect(useInboxStore.getState().incoming).not.toBeNull());

      useInboxStore.getState().showHeld();

      expect(useInboxStore.getState().threads).toEqual(incoming);
      expect(useInboxStore.getState().incoming).toBeNull();
      expect(useInboxStore.getState().newItemCount()).toBe(0);
    });

    it.each([
      [true, '1 new notification. Press n to load them.'],
      [false, '1 new notification. Go to Account and updates to load them.'],
    ])('should announce a held item with single-key shortcuts %j as "%s"', async (singleKeyShortcuts, message) => {
      usePreferencesStore.setState({ singleKeyShortcuts });
      const announce = vi.spyOn(announcer, 'announce').mockImplementation(() => {});
      await start(() => [...shown, makeThread('c')]);

      await emitSync();

      await vi.waitFor(() => expect(announce).toHaveBeenCalledWith(message));
    });

    it('should announce the full held count and use the plural', async () => {
      const announce = vi.spyOn(announcer, 'announce').mockImplementation(() => {});
      await start(() => [...shown, makeThread('c'), makeThread('d')]);

      await emitSync();

      await vi.waitFor(() => expect(announce).toHaveBeenCalledWith('2 new notifications. Go to Account and updates to load them.'));
    });

    it('should announce again only for items not announced before', async () => {
      const announce = vi.spyOn(announcer, 'announce').mockImplementation(() => {});
      let incoming = [...shown, makeThread('c')];
      await start(() => incoming);
      await emitSync();
      await vi.waitFor(() => expect(announce).toHaveBeenCalledTimes(1));

      await emitSync();
      await vi.waitFor(() => expect(useInboxStore.getState().newItemCount()).toBe(1));
      expect(announce).toHaveBeenCalledTimes(1);

      incoming = [...incoming, makeThread('d')];
      await emitSync();

      await vi.waitFor(() => expect(announce).toHaveBeenCalledTimes(2));
      expect(announce).toHaveBeenLastCalledWith('2 new notifications. Go to Account and updates to load them.');
    });

    it('should announce nothing when the sync adds nothing new', async () => {
      const announce = vi.spyOn(announcer, 'announce').mockImplementation(() => {});
      await start(() => shown);

      await emitSync();

      await vi.waitFor(() => expect(useInboxStore.getState().incoming).toEqual(shown));
      expect(announce).not.toHaveBeenCalled();
    });

    it('should apply an action outcome to incoming as well', async () => {
      const incoming = [makeThread('a'), makeThread('b'), makeThread('c')];
      installTauriMocks({
        get_inbox: () => ({ threads: incoming, sync, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }),
        mark_read: () => ({ threads: [makeThread('c', { unread: false })], removedRowKeys: [] }),
      });
      useInboxStore.setState({ threads: [makeThread('a'), makeThread('b'), makeThread('c')] });
      await useInboxStore.getState().subscribe();
      await emitSync();
      await vi.waitFor(() => expect(useInboxStore.getState().incoming).not.toBeNull());

      await useInboxStore.getState().applyAction('read', ['c']);

      expect(useInboxStore.getState().incoming?.find((thread) => thread.id === 'c')?.unread).toBe(false);
    });
  });

  describe('applyAction', () => {
    const visibleIds = () =>
      useInboxStore
        .getState()
        .visibleThreads()
        .map((thread) => thread.id);

    it('should remove the thread before mark_done resolves and keep it removed once the outcome names it', async () => {
      const command = deferred<ActionOutcome>();
      installTauriMocks({ mark_done: () => command.promise });
      useInboxStore.setState({ threads: [makeThread('a'), makeThread('b')] });

      const running = useInboxStore.getState().applyAction('done', ['a']);

      expect(visibleIds()).toEqual(['b']);
      command.resolve({ threads: [], removedRowKeys: ['a'] });
      await running;
      expect(useInboxStore.getState().pending.size).toBe(0);
      expect(useInboxStore.getState().threads.map((thread) => thread.id)).toEqual(['b']);
    });

    it('should drop a pull request row named by its row key', async () => {
      installTauriMocks({ mark_done: () => ({ threads: [], removedRowKeys: ['acme/web#1'] }) });
      useInboxStore.setState({ threads: [makeThread('a', { rowKey: 'acme/web#1' }), makeThread('b')] });

      await useInboxStore.getState().applyAction('done', ['acme/web#1']);

      expect(useInboxStore.getState().threads.map((thread) => thread.id)).toEqual(['b']);
    });

    it('should update a pull request row whose returned row has another id', async () => {
      installTauriMocks({ mark_read: () => ({ threads: [makeThread('run', { rowKey: 'acme/web#1', unread: false })], removedRowKeys: ['a'] }) });
      useInboxStore.setState({ threads: [makeThread('a', { rowKey: 'acme/web#1' })] });

      await useInboxStore.getState().applyAction('read', ['acme/web#1']);

      expect(useInboxStore.getState().threads.map((thread) => [thread.id, thread.unread])).toEqual([['a', false]]);
    });

    describe('on a pull request row while the screen lacks its newest notification', () => {
      const pullRequest = (notificationIds: string[], overrides: Partial<Thread> = {}) => makeThread(notificationIds[0], { rowKey: 'acme/web#1', notificationIds, ...overrides });
      const failure: Partial<Thread> = { updates: ['workflow-failed'], failedWorkflows: ['CI'] };

      it.each<[TriageKind, string, string[]]>([
        ['done', 'mark_done', ['own', 'run']],
        ['read', 'mark_read', ['own', 'run']],
        ['unread', 'mark_unread', ['own', 'run']],
        ['bookmark', 'set_bookmarked', ['own', 'run']],
        ['unbookmark', 'set_bookmarked', ['own', 'run']],
        ['subscribe', 'subscribe', ['own']],
        ['unsubscribe', 'unsubscribe', ['own']],
      ])('should send %s for the notifications the screen shows and no other', async (kind, command, ids) => {
        const handler = vi.fn(() => ok);
        installTauriMocks({ [command]: handler });
        useInboxStore.setState({ threads: [pullRequest(['own', 'run'])], incoming: [pullRequest(['own', 'run', 'run-2'], failure)] });

        await useInboxStore.getState().applyAction(kind, ['acme/web#1']);

        expect(handler).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ids }));
      });

      it('should remove the row on Done and hold what is left of it', async () => {
        const left = pullRequest(['run'], failure);
        installTauriMocks({ mark_done: () => ({ threads: [left], removedRowKeys: [] }) });
        useInboxStore.setState({ threads: [pullRequest(['own'])], incoming: [pullRequest(['own', 'run'], failure)] });

        await useInboxStore.getState().applyAction('done', ['acme/web#1']);

        expect(useInboxStore.getState().threads).toEqual([]);
        expect(useInboxStore.getState().incoming).toEqual([left]);
      });

      it('should keep a bookmarked row Done', async () => {
        installTauriMocks({ mark_done: () => ({ threads: [pullRequest(['run', 'own'], { ...failure, bookmarked: true })], removedRowKeys: [] }) });
        useInboxStore.setState({ threads: [pullRequest(['own'], { bookmarked: true })] });

        await useInboxStore.getState().applyAction('done', ['acme/web#1']);

        expect(useInboxStore.getState().threads).toMatchObject([{ notificationIds: ['own'], isDone: true }]);
      });

      it('should show the row read on Read and keep the other notification held as unread', async () => {
        const held = pullRequest(['own', 'run'], failure);
        installTauriMocks({ mark_read: () => ({ threads: [held], removedRowKeys: [] }) });
        useInboxStore.setState({ threads: [pullRequest(['own'], { updates: ['commented'] })], incoming: [held] });

        await useInboxStore.getState().applyAction('read', ['acme/web#1']);

        expect(useInboxStore.getState().threads).toMatchObject([{ notificationIds: ['own'], unread: false, updates: [] }]);
        expect(useInboxStore.getState().incoming).toMatchObject([{ unread: true, updates: ['workflow-failed'] }]);
        expect(useInboxStore.getState().hasNewUpdates('acme/web#1')).toBe(true);
      });
    });

    it('should make no get_inbox call when an action succeeds', async () => {
      const getInbox = vi.fn(() => ({ threads: [], sync, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }));
      installTauriMocks({ mark_read: () => ({ threads: [makeThread('a', { unread: false })], removedRowKeys: [] }), get_inbox: getInbox });
      useInboxStore.setState({ threads: [makeThread('a')] });

      await useInboxStore.getState().applyAction('read', ['a']);

      expect(getInbox).not.toHaveBeenCalled();
      expect(useInboxStore.getState().threads[0].unread).toBe(false);
    });

    it.each<[TriageKind, string, Partial<Thread>]>([
      ['read', 'mark_read', { unread: false, isDone: true }],
      ['bookmark', 'set_bookmarked', { bookmarked: true }],
      ['unsubscribe', 'unsubscribe', { unsubscribed: true }],
    ])('should take only the fields %s owns from a returned row', async (kind, command, owned) => {
      const returned = makeThread('a', { unread: false, title: 'Renamed upstream', updatedAt: '2026-02-01T00:00:00Z', bookmarked: true, unsubscribed: true, isDone: true });
      installTauriMocks({ [command]: () => ({ threads: [returned], removedRowKeys: [] }) });
      useInboxStore.setState({ threads: [makeThread('a')] });

      await useInboxStore.getState().applyAction(kind, ['a']);

      expect(useInboxStore.getState().threads[0]).toEqual(makeThread('a', owned));
    });

    it('should drop the update kinds at once when the thread is marked read', () => {
      installTauriMocks({ mark_read: () => new Promise(() => undefined) });
      useInboxStore.setState({ threads: [makeThread('a', { updates: ['commented'] })] });

      void useInboxStore.getState().applyAction('read', ['a']);

      expect(useInboxStore.getState().visibleThreads()[0].updates).toEqual([]);
    });

    it('should show the update kinds a returned row has after Mark as unread', async () => {
      installTauriMocks({ mark_unread: () => ({ threads: [makeThread('a', { updates: ['approved'] })], removedRowKeys: [] }) });
      useInboxStore.setState({ threads: [makeThread('a', { unread: false })] });

      await useInboxStore.getState().applyAction('unread', ['a']);

      expect(useInboxStore.getState().threads[0].updates).toEqual(['approved']);
    });

    it('should neither add nor reveal attention items the screen does not show', async () => {
      const shown = makeThread('a', { attention: [attentionItem('mention')] });
      const returned = makeThread('a', { unread: false, attention: [attentionItem('mention', false), attentionItem('assign')] });
      installTauriMocks({ mark_read: () => ({ threads: [returned], removedRowKeys: [] }) });
      useInboxStore.setState({ threads: [shown] });

      await useInboxStore.getState().applyAction('read', ['a']);

      expect(useInboxStore.getState().threads[0].attention.map((entry) => [entry.category, entry.unread])).toEqual([['mention', false]]);
    });

    it('should ignore a returned row the screen does not show', async () => {
      installTauriMocks({ mark_read: () => ({ threads: [makeThread('new', { unread: false })], removedRowKeys: [] }) });
      useInboxStore.setState({ threads: [makeThread('a')] });

      await useInboxStore.getState().applyAction('read', ['a']);

      expect(useInboxStore.getState().threads.map((thread) => thread.id)).toEqual(['a']);
    });

    it('should keep a bookmarked thread visible as Done instead of removing it', async () => {
      const command = deferred<typeof ok>();
      installTauriMocks({ mark_done: () => command.promise });
      useInboxStore.setState({ threads: [makeThread('a', { bookmarked: true })] });

      void useInboxStore.getState().applyAction('done', ['a']);

      expect(useInboxStore.getState().visibleThreads()[0]).toMatchObject({ id: 'a', isDone: true });
    });

    it.each<[TriageKind, string, Partial<Thread>]>([
      ['read', 'mark_read', { unread: false }],
      ['unread', 'mark_unread', { unread: true }],
      ['bookmark', 'set_bookmarked', { bookmarked: true }],
      ['unbookmark', 'set_bookmarked', { bookmarked: false }],
      ['unsubscribe', 'unsubscribe', { unsubscribed: true }],
      ['subscribe', 'subscribe', { unsubscribed: false }],
    ])('should show %s at once and call %s', async (kind, command, expected) => {
      const result = deferred<typeof ok>();
      const handler = vi.fn(() => result.promise);
      installTauriMocks({ [command]: handler });
      useInboxStore.setState({ threads: [makeThread('a', { unread: kind === 'unread' ? false : true, bookmarked: kind === 'unbookmark', unsubscribed: kind === 'subscribe' })] });

      void useInboxStore.getState().applyAction(kind, ['a']);

      expect(useInboxStore.getState().visibleThreads()[0]).toMatchObject(expected);
      expect(handler).toHaveBeenCalledOnce();
    });

    it('should restore every thread when the command rejects', async () => {
      installTauriMocks({
        set_bookmarked: () => {
          throw new Error('database is locked');
        },
      });
      useInboxStore.setState({ threads: [makeThread('a')] });

      await useInboxStore.getState().applyAction('bookmark', ['a']);

      expect(useInboxStore.getState().visibleThreads()[0].bookmarked).toBe(false);
      expect(useViewStore.getState().failure).toEqual({ message: "Couldn't bookmark threads. Free up disk space on your computer, then try again." });
    });

    it('should keep pending edits for threads still in flight when inbox-changed reloads the snapshot', async () => {
      const command = deferred<typeof ok>();
      installTauriMocks({ mark_done: () => command.promise, get_inbox: () => ({ threads: [makeThread('a'), makeThread('b')], sync, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }) });
      useInboxStore.setState({ threads: [makeThread('a'), makeThread('b')] });
      await useInboxStore.getState().subscribe();

      void useInboxStore.getState().applyAction('done', ['a', 'b']);
      await emitMockEvent('inbox-changed', { source: 'sync' });
      await vi.waitFor(() => expect(useInboxStore.getState().threads).toHaveLength(2));

      expect(visibleIds()).toEqual([]);
    });

    it.each<[TriageKind, string, string[], string]>([
      ['done', 'mark_done', ['a'], 'Marked as done: Fix the build'],
      ['done', 'mark_done', ['a', 'b'], 'Marked as done: 2 threads'],
      ['read', 'mark_read', ['a'], 'Marked as read: Fix the build'],
      ['read', 'mark_read', ['a', 'b'], 'Marked as read: 2 threads'],
      ['unread', 'mark_unread', ['a'], 'Marked as unread: Fix the build'],
      ['unread', 'mark_unread', ['a', 'b'], 'Marked as unread: 2 threads'],
      ['bookmark', 'set_bookmarked', ['a'], 'Bookmarked: Fix the build'],
      ['bookmark', 'set_bookmarked', ['a', 'b'], 'Bookmarked: 2 threads'],
      ['unbookmark', 'set_bookmarked', ['a'], 'Removed bookmark: Fix the build'],
      ['unbookmark', 'set_bookmarked', ['a', 'b'], 'Removed bookmark: 2 threads'],
      ['unsubscribe', 'unsubscribe', ['a'], 'Unsubscribed from Fix the build'],
      ['unsubscribe', 'unsubscribe', ['a', 'b'], 'Unsubscribed from 2 threads'],
      ['subscribe', 'subscribe', ['a'], 'Subscribed to Fix the build'],
      ['subscribe', 'subscribe', ['a', 'b'], 'Subscribed to 2 threads'],
    ])('should announce %s on %j once it succeeds', async (kind, command, ids, message) => {
      const announce = vi.spyOn(announcer, 'announce').mockImplementation(() => {});
      installTauriMocks({ [command]: () => ok, get_inbox: () => ({ threads: [], sync, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }) });
      useInboxStore.setState({ threads: [makeThread('a', { title: 'Fix the build' }), makeThread('b')] });

      await useInboxStore.getState().applyAction(kind, ids);

      expect(announce.mock.calls).toEqual([[message]]);
    });

    it('should announce nothing when the command rejects', async () => {
      const announce = vi.spyOn(announcer, 'announce').mockImplementation(() => {});
      installTauriMocks({
        mark_read: () => {
          throw new Error('GitHub said no');
        },
      });
      useInboxStore.setState({ threads: [makeThread('a')] });

      await useInboxStore.getState().applyAction('read', ['a']);

      expect(announce).not.toHaveBeenCalled();
    });

    it('should not announce a success when asked to stay silent', async () => {
      const announce = vi.spyOn(announcer, 'announce').mockImplementation(() => {});
      installTauriMocks({ mark_read: () => ({ threads: [makeThread('a', { unread: false })], removedRowKeys: [] }) });
      useInboxStore.setState({ threads: [makeThread('a')] });

      await useInboxStore.getState().applyAction('read', ['a'], { announce: false });

      expect(useInboxStore.getState().threads[0].unread).toBe(false);
      expect(announce).not.toHaveBeenCalled();
    });
  });

  describe('applyAction on attention items', () => {
    const item = attentionItem;
    const withItems = (overrides: Partial<Thread> = {}) => makeThread('a', { attention: [item('mention'), item('review-requested')], ...overrides });
    const visibleAttention = () =>
      useInboxStore
        .getState()
        .visibleThreads()[0]
        .attention.map((entry) => [entry.category, entry.unread]);

    it.each<TriageKind>(['read', 'unread'])('should call set_attention_read for that item only on %s', async (kind) => {
      const setRead = vi.fn(() => ok);
      const markRead = vi.fn(() => ok);
      installTauriMocks({ set_attention_read: setRead, mark_read: markRead, mark_unread: markRead, get_inbox: () => ({ threads: [], sync, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }) });
      useInboxStore.setState({ threads: [withItems()] });

      await useInboxStore.getState().applyAction(kind, ['a:mention']);

      expect(setRead.mock.calls).toEqual([[{ threadId: 'a', category: 'mention', read: kind === 'read', eventIds: ['e'] }]]);
      expect(markRead).not.toHaveBeenCalled();
    });

    it.each<[TriageKind, AttentionCategory, boolean]>([
      ['read', 'approval-requested', false],
      ['read', 'security-alert', false],
      ['unread', 'approval-requested', true],
      ['unread', 'security-alert', true],
    ])('should call the thread command on %s of a %s item and show the thread and the item at once', (kind, category, unread) => {
      const setRead = vi.fn(() => ok);
      const threadCommand = vi.fn(() => new Promise<typeof ok>(() => undefined));
      installTauriMocks({ set_attention_read: setRead, [kind === 'read' ? 'mark_read' : 'mark_unread']: threadCommand });
      useInboxStore.setState({ threads: [makeThread('a', { unread: !unread, attention: [item(category, !unread), item('mention', !unread)] })] });

      void useInboxStore.getState().applyAction(kind, [`a:${category}`]);

      expect(threadCommand).toHaveBeenCalledWith({ ids: ['a'] });
      expect(setRead).not.toHaveBeenCalled();
      expect(useInboxStore.getState().visibleThreads()[0].unread).toBe(unread);
      expect(visibleAttention()).toEqual([
        [category, unread],
        ['mention', false],
      ]);
    });

    it('should show Read on one item at once and leave the thread and the other item alone', () => {
      installTauriMocks({ set_attention_read: () => new Promise(() => undefined) });
      useInboxStore.setState({ threads: [withItems()] });

      void useInboxStore.getState().applyAction('read', ['a:mention']);

      expect(visibleAttention()).toEqual([
        ['mention', false],
        ['review-requested', true],
      ]);
      expect(useInboxStore.getState().visibleThreads()[0].unread).toBe(true);
    });

    it('should mark every attention item read when the thread is marked read', () => {
      installTauriMocks({ mark_read: () => new Promise(() => undefined) });
      useInboxStore.setState({ threads: [withItems()] });

      void useInboxStore.getState().applyAction('read', ['a']);

      expect(visibleAttention()).toEqual([
        ['mention', false],
        ['review-requested', false],
      ]);
    });

    it('should clear an event item with clear_attention on Done and keep the thread and its other items', () => {
      const clear = vi.fn(() => new Promise<typeof ok>(() => undefined));
      const done = vi.fn(() => ok);
      installTauriMocks({ clear_attention: clear, mark_done: done });
      useInboxStore.setState({ threads: [withItems()] });

      void useInboxStore.getState().applyAction('done', ['a:mention']);

      expect(clear).toHaveBeenCalledWith({ threadId: 'a', category: 'mention', eventIds: ['e'] });
      expect(done).not.toHaveBeenCalled();
      expect(visibleAttention()).toEqual([['review-requested', true]]);
      expect(useInboxStore.getState().visibleThreads()[0].isDone).toBe(false);
    });

    it.each<AttentionCategory>(['approval-requested', 'security-alert'])('should mark the thread Done for a %s item and remove it from every list', (category) => {
      const clear = vi.fn(() => ok);
      const done = vi.fn(() => new Promise<typeof ok>(() => undefined));
      installTauriMocks({ clear_attention: clear, mark_done: done });
      useInboxStore.setState({ threads: [makeThread('a', { attention: [item(category), item('mention')] })] });

      void useInboxStore.getState().applyAction('done', [`a:${category}`]);

      expect(done).toHaveBeenCalledWith({ ids: ['a'] });
      expect(clear).not.toHaveBeenCalled();
      expect(useInboxStore.getState().visibleThreads()).toEqual([]);
    });

    it('should bookmark the thread of an attention item', () => {
      const bookmark = vi.fn(() => new Promise<typeof ok>(() => undefined));
      installTauriMocks({ set_bookmarked: bookmark });
      useInboxStore.setState({ threads: [withItems()] });

      void useInboxStore.getState().applyAction('bookmark', ['a:mention', 'a:review-requested']);

      expect(bookmark).toHaveBeenCalledWith({ ids: ['a'], bookmarked: true });
      expect(useInboxStore.getState().visibleThreads()[0].bookmarked).toBe(true);
    });

    it('should restore an item and report the failure when set_attention_read rejects', async () => {
      installTauriMocks({
        set_attention_read: () => {
          throw new Error('database is locked');
        },
      });
      useInboxStore.setState({ threads: [withItems()] });

      await useInboxStore.getState().applyAction('read', ['a:mention']);

      expect(visibleAttention()).toEqual([
        ['mention', true],
        ['review-requested', true],
      ]);
      expect(useViewStore.getState().failure).toEqual({ message: "Couldn't mark items as read. Free up disk space on your computer, then try again." });
    });

    describe('with a held event in the item', () => {
      const event = (id: string, createdAt: string) => ({ id, createdAt });
      const seen = event('e1', '2026-01-02T00:00:00Z');
      const fresh = event('e2', '2026-01-03T00:00:00Z');
      const mention = (events: { id: string; createdAt: string }[], unread = true) => ({ category: 'mention' as const, events, latestEventAt: events[events.length - 1].createdAt, unread, teams: [] });

      beforeEach(() => {
        useInboxStore.setState({
          threads: [makeThread('a', { unread: false, attention: [mention([seen]), item('review-requested')] })],
          incoming: [makeThread('a', { unread: true, attention: [mention([seen, fresh]), item('review-requested')] })],
        });
      });

      it('should clear only the shown events on Done and keep the held event for loading', async () => {
        const clear = vi.fn(() => ({ threads: [makeThread('a', { unread: true, attention: [mention([fresh]), item('review-requested')] })], removedRowKeys: [] }));
        installTauriMocks({ clear_attention: clear });

        await useInboxStore.getState().applyAction('done', ['a:mention']);

        expect(clear).toHaveBeenCalledWith({ threadId: 'a', category: 'mention', eventIds: ['e1'] });
        expect(useInboxStore.getState().threads[0]).toMatchObject({ unread: false, attention: [item('review-requested')] });
        useInboxStore.getState().showHeld();
        expect(useInboxStore.getState().threads[0].attention).toEqual([mention([fresh]), item('review-requested')]);
      });

      it('should show the item read on Read while the held event stays unread for loading', async () => {
        installTauriMocks({ set_attention_read: () => ({ threads: [makeThread('a', { unread: true, attention: [mention([seen, fresh]), item('review-requested')] })], removedRowKeys: [] }) });

        await useInboxStore.getState().applyAction('read', ['a:mention']);

        expect(visibleAttention()).toEqual([
          ['mention', false],
          ['review-requested', true],
        ]);
        expect(useInboxStore.getState().threads[0].unread).toBe(false);
        expect(useInboxStore.getState().incoming?.[0].attention[0].unread).toBe(true);
      });
    });

    it('should clear two items of one thread in one bulk Done', async () => {
      installTauriMocks({ clear_attention: () => ({ threads: [withItems()], removedRowKeys: [] }) });
      useInboxStore.setState({ threads: [withItems()] });

      await useInboxStore.getState().applyAction('done', ['a:mention', 'a:review-requested']);

      expect(useInboxStore.getState().threads[0].attention).toEqual([]);
    });

    it('should count attention items as items in the announcement', async () => {
      const announce = vi.spyOn(announcer, 'announce').mockImplementation(() => {});
      installTauriMocks({ set_attention_read: () => ({ threads: [], removedRowKeys: [] }), get_inbox: () => ({ threads: [withItems()], sync, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }) });
      useInboxStore.setState({ threads: [withItems()] });

      await useInboxStore.getState().applyAction('read', ['a:mention', 'a:review-requested']);

      expect(announce.mock.calls).toEqual([['Marked as read: 2 items']]);
    });
  });

  describe('reminders', () => {
    const dueAt = '2026-02-01T09:00:00.000Z';
    const reminder = { dueAt, isDue: false, leavesAt: null };
    const inboxKeys = () =>
      useInboxStore
        .getState()
        .visibleThreads()
        .filter((thread) => !thread.isDone)
        .map((thread) => thread.rowKey);

    it('should show a set reminder at once, keep the thread in Inbox, and keep it after loading held updates', async () => {
      const answer = deferred<ActionOutcome>();
      installTauriMocks({ set_reminder: () => answer.promise });
      useInboxStore.setState({ threads: [makeThread('a')], incoming: [makeThread('a', { title: 'newer' })] });

      const saving = useInboxStore.getState().setReminder('a', dueAt);

      expect(useInboxStore.getState().visibleThreads()[0].reminder).toEqual(reminder);
      expect(inboxKeys()).toEqual(['a']);

      // Only the reminder is taken from the returned row, whose read state may count held changes.
      answer.resolve({ threads: [makeThread('a', { reminder, unread: false })], removedRowKeys: [] });
      await saving;

      expect(useInboxStore.getState().threads[0]).toMatchObject({ reminder, unread: true });
      useInboxStore.getState().showHeld();
      expect(useInboxStore.getState().visibleThreads()[0]).toMatchObject({ reminder, title: 'newer' });
    });

    it('should roll a reminder back and say so when it cannot be saved', async () => {
      installTauriMocks({
        set_reminder: () => {
          throw new Error('disk full');
        },
      });
      useInboxStore.setState({ threads: [makeThread('a')] });

      await useInboxStore.getState().setReminder('a', dueAt);

      expect(useInboxStore.getState().visibleThreads()[0].reminder).toBeNull();
      expect(useViewStore.getState().failure?.message).toBe("Couldn't set the reminder. Free up disk space on your computer, then try again.");
    });

    it('should take a Done thread without a bookmark out when its reminder is removed', async () => {
      const answer = deferred<ActionOutcome>();
      installTauriMocks({ remove_reminder: () => answer.promise });
      useInboxStore.setState({ threads: [makeThread('a', { isDone: true, reminder })] });

      const saving = useInboxStore.getState().removeReminder('a');

      expect(useInboxStore.getState().visibleThreads()).toEqual([]);

      answer.resolve({ threads: [], removedRowKeys: ['a'] });
      await saving;
      expect(useInboxStore.getState().threads).toEqual([]);
    });

    it.each([
      { kind: 'done' as const, command: 'mark_done', overrides: {}, expected: { isDone: true, reminder } },
      { kind: 'unbookmark' as const, command: 'set_bookmarked', overrides: { isDone: true, bookmarked: true }, expected: { bookmarked: false, reminder } },
    ])('should keep a thread that has a reminder through $kind', async ({ kind, command, overrides, expected }) => {
      const answer = deferred<ActionOutcome>();
      installTauriMocks({ [command]: () => answer.promise });
      useInboxStore.setState({ threads: [makeThread('a', { ...overrides, reminder })] });

      const saving = useInboxStore.getState().applyAction(kind, ['a']);

      expect(useInboxStore.getState().visibleThreads()).toMatchObject([expected]);
      answer.resolve(ok);
      await saving;
    });

    it('should show a reminder that comes due while focused, although the newer activity is held', async () => {
      const before = makeThread('a', { reminder });
      const due = { ...reminder, isDue: true };
      installTauriMocks({ get_inbox: () => ({ threads: [makeThread('a', { title: 'newer', activityAt: '2026-01-03T00:00:00Z', reminder: due })], sync, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }) });
      useInboxStore.setState({ threads: [before] });
      useWindowFocusStore.setState({ focused: true });
      const stop = await useInboxStore.getState().subscribe();

      await emitMockEvent('inbox-changed', { source: 'sync' });

      await vi.waitFor(() => expect(useInboxStore.getState().incoming).not.toBeNull());
      expect(useInboxStore.getState().threads[0]).toMatchObject({ title: 'a', reminder: due });
      stop();
    });

    it('should leave the rows as they are when a held sync brings the same reminder', async () => {
      installTauriMocks({ get_inbox: () => ({ threads: [makeThread('a', { reminder: { ...reminder } })], sync, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }) });
      const threads = [makeThread('a', { reminder })];
      useInboxStore.setState({ threads });
      useWindowFocusStore.setState({ focused: true });
      const stop = await useInboxStore.getState().subscribe();

      await emitMockEvent('inbox-changed', { source: 'sync' });

      await vi.waitFor(() => expect(useInboxStore.getState().incoming).not.toBeNull());
      expect(useInboxStore.getState().threads).toBe(threads);
      stop();
    });

    it('should move from Reminders to Inbox when the last reminder is removed, and not before', async () => {
      installTauriMocks({ remove_reminder: ({ ids }) => (ids[0] === 'a' ? { threads: [makeThread('a')], removedRowKeys: [] } : { threads: [], removedRowKeys: ids }) });
      useViewStore.setState({ nav: { kind: 'reminders' } });
      useInboxStore.setState({ threads: [makeThread('a', { reminder }), makeThread('b', { isDone: true, reminder })] });

      await useInboxStore.getState().removeReminder('a');

      expect(useViewStore.getState().nav).toEqual({ kind: 'reminders' });

      await useInboxStore.getState().removeReminder('b');

      expect(useViewStore.getState().nav).toEqual({ kind: 'inbox' });
    });

    it('should drop a row from the selection when removing its reminder takes it out of Reminders', async () => {
      installTauriMocks({ remove_reminder: ({ ids }) => (ids[0] === 'a' ? { threads: [makeThread('a')], removedRowKeys: [] } : { threads: [], removedRowKeys: ids }) });
      useViewStore.setState({ nav: { kind: 'reminders' }, selection: new Set(['a', 'b']) });
      useInboxStore.setState({ threads: [makeThread('a', { reminder }), makeThread('b', { reminder })] });

      await useInboxStore.getState().removeReminder('a');

      expect([...useViewStore.getState().selection]).toEqual(['b']);
    });
  });

  describe('an opened thread that no list shows', () => {
    const dueAt = '2026-02-01T09:00:00.000Z';
    const reminder = { dueAt, isDue: false, leavesAt: null };
    const found = makeThread('z', { isDone: true, unread: false });
    const keyed = () =>
      useInboxStore
        .getState()
        .lookupThreads()
        .find((thread) => thread.rowKey === 'z');
    const rowKeys = (threads: Thread[] | null) => threads?.map((thread) => thread.rowKey);

    function openFound() {
      useInboxStore.setState({ threads: [makeThread('a'), makeThread('b')], openedThread: found });
      useViewStore.setState({ openId: 'z' });
    }

    it('should forget it when the reader opens something else or closes it', () => {
      openFound();
      useViewStore.getState().setOpenId(null);

      expect(useInboxStore.getState().openedThread).toBeNull();
      expect(keyed()).toBeUndefined();
    });

    it('should use the snapshot row once a sync brings the thread back', () => {
      openFound();
      useInboxStore.setState({ threads: [makeThread('z', { title: 'back' })] });

      expect(keyed()?.title).toBe('back');
    });

    it('should keep it in Reminders after another thread opens while a sync is held, though the reader left before the save ended', async () => {
      const answer = deferred<ActionOutcome>();
      installTauriMocks({ set_reminder: () => answer.promise });
      openFound();
      useInboxStore.setState({ incoming: [makeThread('a'), makeThread('b'), makeThread('c')] });

      const saving = useInboxStore.getState().setReminder('z', dueAt);
      expect(keyed()?.reminder).toEqual(reminder);
      useViewStore.getState().setOpenId('a');
      answer.resolve({ threads: [makeThread('z', { isDone: true, unread: false, reminder })], removedRowKeys: [] });
      await saving;
      useViewStore.getState().setOpenId('b');

      expect(useInboxStore.getState().threads.find((thread) => thread.rowKey === 'z')?.reminder).toEqual(reminder);
      useInboxStore.getState().showHeld();
      expect(useInboxStore.getState().threads.find((thread) => thread.rowKey === 'z')?.reminder).toEqual(reminder);
    });

    it('should not add a second row when a sync brought the thread in during the save', async () => {
      const answer = deferred<ActionOutcome>();
      installTauriMocks({ set_bookmarked: () => answer.promise });
      openFound();

      const saving = useInboxStore.getState().applyAction('bookmark', ['z']);
      useInboxStore.setState({ threads: [makeThread('z')], incoming: [makeThread('z')] });
      answer.resolve({ threads: [makeThread('z', { bookmarked: true })], removedRowKeys: [] });
      await saving;

      expect(rowKeys(useInboxStore.getState().threads)).toEqual(['z']);
      expect(rowKeys(useInboxStore.getState().incoming)).toEqual(['z']);
      expect(useInboxStore.getState().threads[0].bookmarked).toBe(true);
    });

    it.each([
      { name: 'a reminder', command: 'set_reminder', act: () => useInboxStore.getState().setReminder('z', dueAt), message: "Couldn't set the reminder." },
      { name: 'a bookmark', command: 'set_bookmarked', act: () => useInboxStore.getState().applyAction('bookmark', ['z']), message: "Couldn't bookmark" },
    ])('should roll back $name that cannot be saved and leave the thread unlisted', async ({ command, act, message }) => {
      installTauriMocks({
        [command]: () => {
          throw new Error('disk full');
        },
      });
      openFound();

      await act();

      expect(keyed()).toEqual(found);
      expect(rowKeys(useInboxStore.getState().threads)).toEqual(['a', 'b']);
      expect(useViewStore.getState().failure?.message).toContain(message);
    });

    it('should stay open with the right state through bookmark and remove bookmark', async () => {
      const removal = deferred<ActionOutcome>();
      installTauriMocks({ set_bookmarked: ({ bookmarked }) => (bookmarked ? { threads: [makeThread('z', { isDone: true, unread: false, bookmarked: true })], removedRowKeys: [] } : removal.promise) });
      openFound();

      await useInboxStore.getState().applyAction('bookmark', ['z']);
      expect(keyed()?.bookmarked).toBe(true);
      expect(rowKeys(useInboxStore.getState().threads)).toEqual(['a', 'b', 'z']);
      const removing = useInboxStore.getState().applyAction('unbookmark', ['z']);
      expect(keyed()?.bookmarked).toBe(false);
      removal.resolve({ threads: [], removedRowKeys: ['z'] });
      await removing;

      expect(keyed()?.bookmarked).toBe(false);
      expect(rowKeys(useInboxStore.getState().threads)).toEqual(['a', 'b']);
      expect(useViewStore.getState().openId).toBe('z');
    });
  });

  describe('the Done list', () => {
    const dueAt = '2026-02-01T09:00:00.000Z';
    const reminder = { dueAt, isDue: false, leavesAt: null };
    const done = (id: string, overrides: Partial<Thread> = {}) => makeThread(id, { isDone: true, unread: false, ...overrides });
    const listed = () => currentItems().map((item) => item.key);
    const inbox = (threads: Thread[]) => ({ threads, sync, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } });
    let stored: Thread[];

    beforeEach(() => {
      stored = [done('z')];
    });

    async function openDoneList(commands: Parameters<typeof installTauriMocks>[0] = {}) {
      installTauriMocks({ list_done_threads: () => stored, get_inbox: () => inbox(useInboxStore.getState().threads), ...commands });
      useViewStore.getState().setNav({ kind: 'done' });
      await vi.waitFor(() => expect(listed()).toEqual(stored.map((thread) => thread.rowKey)));
    }

    it('should add a thread marked Done while it is open', async () => {
      await openDoneList();
      await useInboxStore.getState().subscribe();

      stored = [done('a'), done('z')];
      await emitMockEvent('inbox-changed', { source: 'userAction' });

      await vi.waitFor(() => expect(listed()).toEqual(['a', 'z']));
    });

    it('should show a reminder set from it in Reminders', async () => {
      useInboxStore.setState({ threads: [makeThread('a')] });
      await openDoneList({ set_reminder: () => ({ threads: [done('z', { reminder })], removedRowKeys: [] }) });

      await useInboxStore.getState().setReminder('z', dueAt);
      useViewStore.getState().setNav({ kind: 'reminders' });

      expect(listed()).toEqual(['z']);
    });

    it('should keep the row, without its bookmark, when the last bookmark is removed', async () => {
      stored = [done('z', { bookmarked: true })];
      useInboxStore.setState({ threads: stored });
      const answer = deferred<ActionOutcome>();
      await openDoneList({ set_bookmarked: () => answer.promise });

      const removing = useInboxStore.getState().applyAction('unbookmark', ['z']);
      expect(currentItems().map((item) => item.thread.bookmarked)).toEqual([false]);
      stored = [done('z')];
      answer.resolve({ threads: [], removedRowKeys: ['z'] });
      await removing;

      expect(currentItems().map((item) => item.thread.bookmarked)).toEqual([false]);
    });

    it('should not show the old row again when a sync reads the list while an action is saving', async () => {
      const reads: { resolve: (threads: Thread[]) => void }[] = [];
      await openDoneList();
      installTauriMocks({
        set_bookmarked: () => ({ threads: [done('z', { bookmarked: true })], removedRowKeys: [] }),
        get_inbox: () => inbox([]),
        list_done_threads: () => {
          const read = deferred<Thread[]>();
          reads.push(read);
          return read.promise;
        },
      });
      await useInboxStore.getState().subscribe();

      const saving = useInboxStore.getState().applyAction('bookmark', ['z']);
      await vi.waitFor(() => expect(reads).toHaveLength(1));
      await emitMockEvent('inbox-changed', { source: 'sync' });
      reads[0].resolve([done('z', { bookmarked: true })]);
      await saving;

      expect(currentItems().map((item) => item.thread.bookmarked)).toEqual([true]);
    });

    it('should keep its rows selected through a held sync', async () => {
      useInboxStore.setState({ threads: [makeThread('a')] });
      await openDoneList({ get_inbox: () => inbox([makeThread('a'), makeThread('b')]) });
      await useInboxStore.getState().subscribe();
      useViewStore.setState({ selection: new Set(['z']) });

      await emitMockEvent('inbox-changed', { source: 'sync' });
      await vi.waitFor(() => expect(useInboxStore.getState().incoming).not.toBeNull());

      expect([...useViewStore.getState().selection]).toEqual(['z']);
    });

    it('should keep an open thread in the pane when a held sync returns it to Inbox', async () => {
      await openDoneList({ get_inbox: () => inbox([makeThread('z')]) });
      await useInboxStore.getState().subscribe();
      openItem('z', 'key');

      stored = [];
      await emitMockEvent('inbox-changed', { source: 'sync' });
      await vi.waitFor(() => expect(listed()).toEqual([]));

      expect(useInboxStore.getState().incoming).not.toBeNull();
      expect(resolveItem(useInboxStore.getState().lookupThreads(), 'z')).not.toBeNull();
    });
  });
});
