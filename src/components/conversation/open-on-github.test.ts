import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useInboxStore } from '../../store/inbox-store';
import { useViewStore } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { makeThread } from './conversation-fixtures';
import { openItemOnGithub, openItemsOnGithub } from './open-on-github';

describe('openItemOnGithub', () => {
  beforeEach(() => useInboxStore.setState({ openedThread: null }));

  it('should open the page of an opened thread that no list shows', async () => {
    const openOnGithub = vi.fn();
    installTauriMocks({ open_on_github: openOnGithub });
    useInboxStore.setState({ threads: [], pending: new Map(), openedThread: makeThread({ id: 'found', rowKey: 'acme/web#9', isDone: true, unread: false }) });

    openItemOnGithub('acme/web#9');

    await vi.waitFor(() => expect(openOnGithub).toHaveBeenCalledWith({ threadId: 'found', target: { kind: 'thread', newSince: null } }));
  });

  it('should open the thread page', async () => {
    const openOnGithub = vi.fn();
    installTauriMocks({ open_on_github: openOnGithub });
    useInboxStore.setState({ threads: [makeThread({ id: 'own', rowKey: 'acme/web#1' })], pending: new Map() });

    openItemOnGithub('acme/web#1');

    await vi.waitFor(() => expect(openOnGithub).toHaveBeenCalledWith({ threadId: 'own', target: { kind: 'thread', newSince: null } }));
  });
});

describe('the anchor sent with the link', () => {
  const since = '2026-06-01T10:00:00Z';

  beforeEach(() => {
    useViewStore.setState({ dividerSince: null });
    useInboxStore.setState({ threads: [], pending: new Map() });
  });

  async function openedWith(threadId: string) {
    const openOnGithub = vi.fn();
    installTauriMocks({ open_on_github: openOnGithub });
    openItemOnGithub(threadId);
    await vi.waitFor(() => expect(openOnGithub).toHaveBeenCalledTimes(1));
    return openOnGithub;
  }

  it('should send the captured anchor of the open thread after it is marked read', async () => {
    useInboxStore.setState({ threads: [makeThread({ id: 't1', unread: false, newSince: { time: since, headOid: null } })] });
    useViewStore.setState({ dividerSince: { rowKey: 't1', since: { time: since, headOid: null } } });

    expect(await openedWith('t1')).toHaveBeenCalledWith({ threadId: 't1', target: { kind: 'thread', newSince: since } });
  });

  it('should send its own anchor for another unread thread', async () => {
    useInboxStore.setState({ threads: [makeThread({ id: 't2', unread: true, newSince: { time: since, headOid: null } })] });
    useViewStore.setState({ dividerSince: { rowKey: 't1', since: { time: '2026-05-01T00:00:00Z', headOid: null } } });

    expect(await openedWith('t2')).toHaveBeenCalledWith({ threadId: 't2', target: { kind: 'thread', newSince: since } });
  });

  it('should send null for a read thread', async () => {
    useInboxStore.setState({ threads: [makeThread({ id: 't2', unread: false, newSince: { time: since, headOid: null } })] });

    expect(await openedWith('t2')).toHaveBeenCalledWith({ threadId: 't2', target: { kind: 'thread', newSince: null } });
  });

  it('should send null for a thread with a pending mark-read', async () => {
    useInboxStore.setState({ threads: [makeThread({ id: 't2', unread: true, newSince: { time: since, headOid: null } })], pending: new Map([['t2', { unread: false }]]) });

    expect(await openedWith('t2')).toHaveBeenCalledWith({ threadId: 't2', target: { kind: 'thread', newSince: null } });
  });

  it('should send the item target for a mention item', async () => {
    useInboxStore.setState({ threads: [makeThread({ id: 't1', unread: true, newSince: { time: since, headOid: null } })] });

    expect(await openedWith('t1:mention')).toHaveBeenCalledWith({ threadId: 't1', target: { kind: 'item', category: 'mention' } });
  });

  it('should send the thread target for a whole-thread item', async () => {
    useInboxStore.setState({ threads: [makeThread({ id: 't1', unread: true, newSince: { time: since, headOid: null } })] });

    expect(await openedWith('t1:approval-requested')).toHaveBeenCalledWith({ threadId: 't1', target: { kind: 'thread', newSince: since } });
  });
});

describe('openItemsOnGithub', () => {
  beforeEach(() => {
    useViewStore.setState({ dividerSince: null });
    useInboxStore.setState({ threads: [makeThread({ id: 't1' }), makeThread({ id: 't2' })], pending: new Map() });
  });

  it('should open each item once', async () => {
    const openOnGithub = vi.fn();
    installTauriMocks({ open_on_github: openOnGithub });

    openItemsOnGithub(['t1', 't2', 't1']);

    await vi.waitFor(() => expect(openOnGithub).toHaveBeenCalledTimes(2));
    expect(openOnGithub).toHaveBeenCalledWith({ threadId: 't1', target: { kind: 'thread', newSince: null } });
    expect(openOnGithub).toHaveBeenCalledWith({ threadId: 't2', target: { kind: 'thread', newSince: null } });
  });

  it('should open an event item and its thread separately', async () => {
    const openOnGithub = vi.fn();
    installTauriMocks({ open_on_github: openOnGithub });

    openItemsOnGithub(['t1:mention', 't1', 't1:mention']);

    await vi.waitFor(() => expect(openOnGithub).toHaveBeenCalledTimes(2));
    expect(openOnGithub).toHaveBeenCalledWith({ threadId: 't1', target: { kind: 'item', category: 'mention' } });
    expect(openOnGithub).toHaveBeenCalledWith({ threadId: 't1', target: { kind: 'thread', newSince: null } });
  });
});
