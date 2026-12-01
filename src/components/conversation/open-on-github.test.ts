import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useInboxStore } from '../../store/inbox-store';
import { useViewStore } from '../../store/view-store';
import { installTauriMocks } from '../../test/tauri-mocks';
import { makeThread } from './conversation-fixtures';
import { openItemOnGithub, openItemsOnGithub } from './open-on-github';

describe('openItemOnGithub', () => {
  beforeEach(() => {
    useViewStore.setState({ linkFailure: null });
  });

  it('should leave the view alone when the page opens', async () => {
    const openOnGithub = vi.fn();
    installTauriMocks({ open_on_github: openOnGithub });

    openItemOnGithub('t1');

    await vi.waitFor(() => expect(openOnGithub).toHaveBeenCalledWith({ threadId: 't1', target: { kind: 'thread', newSince: null } }));
    expect(useViewStore.getState().linkFailure).toBeNull();
  });

  it('should offer the thread link to copy when the browser will not open', async () => {
    installTauriMocks({ open_on_github: () => Promise.reject('no browser'), thread_link: () => 'https://github.com/acme/frontend/issues/7' });

    openItemOnGithub('t1');

    await vi.waitFor(() => expect(useViewStore.getState().linkFailure).toEqual({ address: 'https://github.com/acme/frontend/issues/7' }));
  });

  it('should show a banner without an address when the thread has no link either', async () => {
    installTauriMocks({ open_on_github: () => Promise.reject('no browser'), thread_link: () => Promise.reject('the thread has no GitHub page to open') });

    openItemOnGithub('t1');

    await vi.waitFor(() => expect(useViewStore.getState().linkFailure).toEqual({ address: null }));
  });
});

describe('the anchor sent with the link', () => {
  const since = '2026-06-01T10:00:00Z';

  beforeEach(() => {
    useViewStore.setState({ linkFailure: null, dividerSince: null });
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
    useInboxStore.setState({ threads: [makeThread({ id: 't1', unread: false, newSince: since })] });
    useViewStore.setState({ dividerSince: { threadId: 't1', since } });

    expect(await openedWith('t1')).toHaveBeenCalledWith({ threadId: 't1', target: { kind: 'thread', newSince: since } });
  });

  it('should send its own anchor for another unread thread', async () => {
    useInboxStore.setState({ threads: [makeThread({ id: 't2', unread: true, newSince: since })] });
    useViewStore.setState({ dividerSince: { threadId: 't1', since: '2026-05-01T00:00:00Z' } });

    expect(await openedWith('t2')).toHaveBeenCalledWith({ threadId: 't2', target: { kind: 'thread', newSince: since } });
  });

  it('should send null for a read thread', async () => {
    useInboxStore.setState({ threads: [makeThread({ id: 't2', unread: false, newSince: since })] });

    expect(await openedWith('t2')).toHaveBeenCalledWith({ threadId: 't2', target: { kind: 'thread', newSince: null } });
  });

  it('should send null for a thread with a pending mark-read', async () => {
    useInboxStore.setState({ threads: [makeThread({ id: 't2', unread: true, newSince: since })], pending: new Map([['t2', { unread: false }]]) });

    expect(await openedWith('t2')).toHaveBeenCalledWith({ threadId: 't2', target: { kind: 'thread', newSince: null } });
  });

  it('should send the item target for a mention item', async () => {
    useInboxStore.setState({ threads: [makeThread({ id: 't1', unread: true, newSince: since })] });

    expect(await openedWith('t1:mention')).toHaveBeenCalledWith({ threadId: 't1', target: { kind: 'item', category: 'mention' } });
  });

  it('should send the thread target for a whole-thread item', async () => {
    useInboxStore.setState({ threads: [makeThread({ id: 't1', unread: true, newSince: since })] });

    expect(await openedWith('t1:approval-requested')).toHaveBeenCalledWith({ threadId: 't1', target: { kind: 'thread', newSince: since } });
  });

  it('should send the same anchor to thread_link when the browser will not open', async () => {
    const threadLink = vi.fn(() => 'https://github.com/acme/frontend/issues/7');
    installTauriMocks({ open_on_github: () => Promise.reject('no browser'), thread_link: threadLink });
    useViewStore.setState({ dividerSince: { threadId: 't1', since } });

    openItemOnGithub('t1');

    await vi.waitFor(() => expect(threadLink).toHaveBeenCalledWith({ threadId: 't1', target: { kind: 'thread', newSince: since } }));
  });
});

describe('openItemsOnGithub', () => {
  beforeEach(() => {
    useViewStore.setState({ linkFailure: null, dividerSince: null });
    useInboxStore.setState({ threads: [], pending: new Map() });
  });

  it('should open each item once', async () => {
    const openOnGithub = vi.fn();
    installTauriMocks({ open_on_github: openOnGithub });

    openItemsOnGithub(['t1', 't2', 't1']);

    await vi.waitFor(() => expect(openOnGithub).toHaveBeenCalledTimes(2));
    expect(openOnGithub).toHaveBeenCalledWith({ threadId: 't1', target: { kind: 'thread', newSince: null } });
    expect(openOnGithub).toHaveBeenCalledWith({ threadId: 't2', target: { kind: 'thread', newSince: null } });
    expect(useViewStore.getState().linkFailure).toBeNull();
  });

  it('should open an event item and its thread separately', async () => {
    const openOnGithub = vi.fn();
    installTauriMocks({ open_on_github: openOnGithub });

    openItemsOnGithub(['t1:mention', 't1', 't1:mention']);

    await vi.waitFor(() => expect(openOnGithub).toHaveBeenCalledTimes(2));
    expect(openOnGithub).toHaveBeenCalledWith({ threadId: 't1', target: { kind: 'item', category: 'mention' } });
    expect(openOnGithub).toHaveBeenCalledWith({ threadId: 't1', target: { kind: 'thread', newSince: null } });
  });

  it('should show a banner without an address when any item fails to open', async () => {
    installTauriMocks({ open_on_github: ({ threadId }: { threadId: string }) => (threadId === 't2' ? Promise.reject('no browser') : undefined) });

    openItemsOnGithub(['t1', 't2']);

    await vi.waitFor(() => expect(useViewStore.getState().linkFailure).toEqual({ address: null }));
  });
});
