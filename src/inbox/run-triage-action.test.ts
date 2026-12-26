import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeThread } from '../components/conversation/conversation-fixtures';
import type { AttentionCategory } from '../ipc/bindings/AttentionCategory';
import { useInboxStore, type TriageKind } from '../store/inbox-store';
import { useSyncStore } from '../store/sync-store';
import { useViewStore } from '../store/view-store';
import { installTauriMocks } from '../test/tauri-mocks';
import { runTriageAction } from './run-triage-action';

const item = (category: AttentionCategory) => ({ category, events: [{ id: 'e', createdAt: '2026-06-02T00:00:00Z' }], latestEventAt: '2026-06-02T00:00:00Z', unread: true, teams: [] });

const ok = { threads: [], removedRowKeys: [] };

describe('runTriageAction', () => {
  beforeEach(() => {
    useSyncStore.setState({ syncStatus: null });
    useInboxStore.setState(useInboxStore.getInitialState(), true);
    useViewStore.setState({ ...useViewStore.getInitialState(), nav: { kind: 'attention' } });
    installTauriMocks({ clear_attention: () => new Promise(() => undefined), mark_done: () => new Promise(() => undefined) });
  });

  describe('while GitHub is unavailable', () => {
    const IN_AN_HOUR = new Date(Date.now() + 3_600_000).toISOString();
    const states = {
      offline: () => useSyncStore.setState({ syncStatus: { state: 'offline', lastUpdatedAt: null, firstSyncLeft: null } }),
      'rate limited': () => useSyncStore.setState({ syncStatus: { state: 'rateLimited', lastUpdatedAt: null, firstSyncLeft: null, resumeAt: IN_AN_HOUR } }),
      online: () => useSyncStore.setState({ syncStatus: { state: 'idle', lastUpdatedAt: null, firstSyncLeft: null } }),
    };
    const gated = new Set<TriageKind>(['done', 'read', 'subscribe', 'unsubscribe']);
    const kinds: TriageKind[] = ['done', 'read', 'unread', 'bookmark', 'unbookmark', 'subscribe', 'unsubscribe'];

    beforeEach(() => {
      useInboxStore.setState({ threads: [makeThread({ id: 'a' })], pending: new Map() });
      vi.spyOn(useInboxStore.getState(), 'applyAction').mockResolvedValue(undefined);
    });

    afterEach(() => {
      useSyncStore.setState({ syncStatus: null, rateLimitResumeAt: null, rateLimitWaiters: new Map() });
    });

    it.each(kinds.flatMap((kind) => (Object.keys(states) as (keyof typeof states)[]).map((state) => ({ kind, state, applied: state === 'online' || !gated.has(kind) }))))('should apply $kind while $state: $applied', ({ kind, state, applied }) => {
      states[state]();

      runTriageAction(kind, ['a']);

      expect(useInboxStore.getState().applyAction).toHaveBeenCalledTimes(applied ? 1 : 0);
    });
  });

  it.each<TriageKind>(['done', 'read', 'unsubscribe', 'subscribe'])('should send nothing for %s on a Done thread', (kind) => {
    useInboxStore.setState({ threads: [makeThread({ id: 'a', isDone: true, bookmarked: true })] });
    const applyAction = vi.spyOn(useInboxStore.getState(), 'applyAction').mockResolvedValue(undefined);

    runTriageAction(kind, ['a']);

    expect(applyAction).not.toHaveBeenCalled();
  });

  it('should unsubscribe only from the targets that have a subscription to change', () => {
    const unsubscribe = vi.fn(() => ok);
    installTauriMocks({ unsubscribe });
    useInboxStore.setState({ threads: [makeThread({ id: 'own', rowKey: 'acme/web#1', notificationIds: ['own', 'run'] }), makeThread({ id: 'run-2', rowKey: 'acme/web#2', canUnsubscribe: false })] });

    runTriageAction('unsubscribe', ['acme/web#1', 'acme/web#2']);

    expect(unsubscribe).toHaveBeenCalledExactlyOnceWith({ ids: ['own'] });
    expect(
      useInboxStore
        .getState()
        .visibleThreads()
        .map((thread) => thread.unsubscribed)
    ).toEqual([true, false]);
  });

  it('should close the open item and drop it from the selection when Done clears it, and keep the other item of the thread', () => {
    useInboxStore.setState({ threads: [makeThread({ id: 'a', attention: [item('mention'), item('assign')] })], pending: new Map() });
    useViewStore.setState({ openId: 'a:mention', selection: new Set(['a:mention', 'a:assign']) });

    runTriageAction('done', ['a:mention']);

    expect(useViewStore.getState().openId).toBeNull();
    expect([...useViewStore.getState().selection]).toEqual(['a:assign']);
  });

  it('should keep another item of the thread open when Done clears a different item', () => {
    useInboxStore.setState({ threads: [makeThread({ id: 'a', attention: [item('mention'), item('assign')] })], pending: new Map() });
    useViewStore.setState({ openId: 'a:assign' });

    runTriageAction('done', ['a:mention']);

    expect(useViewStore.getState().openId).toBe('a:assign');
  });

  it('should close every open item of a thread that Done removes', () => {
    useInboxStore.setState({ threads: [makeThread({ id: 'a', attention: [item('approval-requested'), item('mention')] })], pending: new Map() });
    useViewStore.setState({ openId: 'a:mention', selection: new Set(['a:mention']) });

    runTriageAction('done', ['a:approval-requested']);

    expect(useViewStore.getState().openId).toBeNull();
    expect(useViewStore.getState().selection.size).toBe(0);
  });

  describe('with new updates held', () => {
    const shownA = makeThread({ id: 'a', attention: [item('mention')] });
    const commands = () => ({
      mark_done: vi.fn(() => ok),
      mark_read: vi.fn(() => ok),
      clear_attention: vi.fn(() => ok),
      unsubscribe: vi.fn(() => ok),
    });

    beforeEach(() => {
      useInboxStore.setState({
        threads: [shownA, makeThread({ id: 'b' })],
        incoming: [makeThread({ id: 'a', unread: true, activityAt: '2026-06-03T00:00:00Z', attention: [item('mention')] }), makeThread({ id: 'b' })],
      });
    });

    it.each([
      ['done', ['a'], "Can't mark as done because this thread has new updates."],
      ['read', ['a'], "Can't mark as read because this thread has new updates."],
      ['done', ['b', 'a'], "Can't mark as done because some of these threads have new updates."],
      ['read', ['a:security-alert'], "Can't mark as read because this thread has new updates."],
      ['done', ['b:mention', 'a'], "Can't mark as done because some of these threads have new updates."],
    ] as const)('should send nothing for %s on %j and offer to load the updates', (kind, keys, message) => {
      const mocks = commands();
      installTauriMocks(mocks);

      runTriageAction(kind, [...keys]);

      expect(mocks.mark_done).not.toHaveBeenCalled();
      expect(mocks.mark_read).not.toHaveBeenCalled();
      expect(mocks.clear_attention).not.toHaveBeenCalled();
      expect(useInboxStore.getState().pending.size).toBe(0);
      expect(useViewStore.getState().failure).toMatchObject({ message, blocked: true, action: { label: 'Load updates' } });
    });

    it.each([
      ['done', ['a']],
      ['read', ['a:security-alert']],
    ] as const)('should refuse %s on %j in the pane when only the open thread is targeted', (kind, keys) => {
      installTauriMocks(commands());
      useViewStore.getState().setOpenId('a');

      runTriageAction(kind, [...keys]);

      expect(useViewStore.getState().newUpdatesRefusal).toMatchObject({ rowKey: 'a', holdId: useInboxStore.getState().holdId });
      expect(useViewStore.getState().failure).toBeNull();
    });

    it('should refuse in an app banner when the targets include a thread that is not open', () => {
      installTauriMocks(commands());
      useViewStore.getState().setOpenId('a');

      runTriageAction('done', ['b', 'a']);

      expect(useViewStore.getState().failure).toMatchObject({ message: "Can't mark as done because some of these threads have new updates.", blocked: true });
      expect(useViewStore.getState().newUpdatesRefusal).toBeNull();
    });

    it('should end the pane refusal when another thread opens', () => {
      installTauriMocks(commands());
      useViewStore.getState().setOpenId('a');
      runTriageAction('done', ['a']);

      useViewStore.getState().setOpenId('b');

      expect(useViewStore.getState().newUpdatesRefusal).toBeNull();
    });

    it('should load the held items and select Inbox from the banner action', () => {
      installTauriMocks(commands());
      runTriageAction('done', ['a']);

      useViewStore.getState().failure?.action?.onAction();

      expect(useInboxStore.getState().incoming).toBeNull();
      expect(useInboxStore.getState().threads[0].activityAt).toBe('2026-06-03T00:00:00Z');
      expect(useViewStore.getState().nav).toEqual({ kind: 'inbox' });
    });

    it('should refuse Done on a pull request row while a failed run is held, even one older than the newest activity shown', () => {
      const shown = makeThread({ id: 'own', rowKey: 'acme/web#1', activityAt: '2026-06-03T00:00:00Z' });
      useInboxStore.setState({ threads: [shown], incoming: [{ ...shown, notificationIds: ['own', 'run'], unread: true, updates: ['workflow-failed'], failedWorkflows: ['CI'] }] });
      const mocks = commands();
      installTauriMocks(mocks);

      runTriageAction('done', ['acme/web#1']);

      expect(mocks.mark_done).not.toHaveBeenCalled();
      expect(useViewStore.getState().failure).toMatchObject({ message: "Can't mark as done because this thread has new updates." });
    });

    it('should let Done go through on a thread whose held update is already read', () => {
      useInboxStore.setState({ incoming: [makeThread({ id: 'a', unread: false, activityAt: '2026-06-03T00:00:00Z', attention: [] }), makeThread({ id: 'b' })] });
      const mocks = commands();
      installTauriMocks(mocks);

      runTriageAction('done', ['a']);

      expect(mocks.mark_done).toHaveBeenCalledOnce();
      expect(useViewStore.getState().failure).toBeNull();
    });

    it.each([
      ['done', 'a:mention', 'clear_attention'],
      ['unsubscribe', 'a', 'unsubscribe'],
    ] as const)('should let %s on %s go through', (kind, key, command) => {
      const mocks = commands();
      installTauriMocks(mocks);

      runTriageAction(kind, [key]);

      expect(mocks[command]).toHaveBeenCalledOnce();
      expect(useViewStore.getState().failure).toBeNull();
    });
  });
});
