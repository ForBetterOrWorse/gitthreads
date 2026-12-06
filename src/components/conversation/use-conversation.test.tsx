import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation } from '../../ipc/bindings/Conversation';
import { installTauriMocks } from '../../test/tauri-mocks';
import { useWindowFocusStore } from '../../store/window-focus-store';
import { useWindowVisibilityStore } from '../../store/window-visibility-store';
import { makeConversation } from './conversation-fixtures';
import { useConversation } from './use-conversation';

describe('useConversation', () => {
  it('should keep the saved copy beside the error when the refresh fails', async () => {
    const saved = makeConversation();
    installTauriMocks({ get_cached_conversation: () => saved, fetch_conversation: () => Promise.reject({ kind: 'forbidden' }) });

    const { result } = renderHook(() => useConversation('t1', '2026-06-01T00:00:00Z'));

    await waitFor(() => expect(result.current.error).toEqual({ kind: 'forbidden' }));
    expect(result.current.conversation).toEqual(saved);
    expect(result.current.savedCopy).toBe(true);
  });

  it('should not show the saved copy of a thread that is no longer open', async () => {
    installTauriMocks({
      get_cached_conversation: ({ threadId }) => (threadId === 't1' ? makeConversation({ threadId: 't1' }) : new Promise<Conversation | null>(() => undefined)),
      fetch_conversation: () => new Promise<Conversation>(() => undefined),
    });

    const { result, rerender } = renderHook(({ threadId }) => useConversation(threadId, '2026-06-01T00:00:00Z'), { initialProps: { threadId: 't1' } });
    await waitFor(() => expect(result.current.conversation).toMatchObject({ threadId: 't1' }));
    rerender({ threadId: 't2' });

    expect(result.current.conversation).toBeNull();
  });

  it('should not call a freshly fetched conversation a saved copy', async () => {
    installTauriMocks({ get_cached_conversation: () => makeConversation({ state: 'open' }), fetch_conversation: () => makeConversation({ state: 'merged' }) });

    const { result } = renderHook(() => useConversation('t1', '2026-06-01T00:00:00Z'));

    await waitFor(() => expect(result.current.conversation).toMatchObject({ state: 'merged' }));
    expect(result.current.savedCopy).toBe(false);
  });
});

describe('useConversation while the window is hidden', () => {
  function countFetches() {
    const fetch = vi.fn(() => makeConversation());
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetch });
    return fetch;
  }

  beforeEach(() => {
    useWindowVisibilityStore.setState({ hidden: false });
    useWindowFocusStore.setState({ focused: true });
  });

  it('should fetch once, not per update, when the window shows again', async () => {
    const fetch = countFetches();
    const { rerender, result } = renderHook(({ updatedAt }) => useConversation('t1', updatedAt), { initialProps: { updatedAt: '2026-06-01T00:00:00Z' } });
    await waitFor(() => expect(result.current.conversation).not.toBeNull());
    expect(fetch).toHaveBeenCalledTimes(1);

    act(() => useWindowVisibilityStore.setState({ hidden: true }));
    rerender({ updatedAt: '2026-06-01T00:01:00Z' });
    rerender({ updatedAt: '2026-06-01T00:02:00Z' });
    await new Promise((done) => setTimeout(done, 20));
    expect(fetch).toHaveBeenCalledTimes(1);

    act(() => useWindowVisibilityStore.setState({ hidden: false }));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    await new Promise((done) => setTimeout(done, 20));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('should fetch an update at once while the window is visible but not focused', async () => {
    const fetch = countFetches();
    useWindowFocusStore.setState({ focused: false });
    const { rerender } = renderHook(({ updatedAt }) => useConversation('t1', updatedAt), { initialProps: { updatedAt: '2026-06-01T00:00:00Z' } });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));

    rerender({ updatedAt: '2026-06-01T00:01:00Z' });

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
  });

  it('should fetch a thread switch at once while the window is hidden, and not again when it shows', async () => {
    const fetch = countFetches();
    const { rerender } = renderHook(({ threadId, updatedAt }) => useConversation(threadId, updatedAt), {
      initialProps: { threadId: 't1', updatedAt: '2026-06-01T00:00:00Z' },
    });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));

    act(() => useWindowVisibilityStore.setState({ hidden: true }));
    rerender({ threadId: 't2', updatedAt: '2026-06-02T00:00:00Z' });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));

    act(() => useWindowVisibilityStore.setState({ hidden: false }));
    await new Promise((done) => setTimeout(done, 20));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('should fetch the first conversation of a thread opened while the window is hidden', async () => {
    const fetch = countFetches();
    useWindowVisibilityStore.setState({ hidden: true });

    renderHook(() => useConversation('t1', '2026-06-01T00:00:00Z'));

    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  });
});
