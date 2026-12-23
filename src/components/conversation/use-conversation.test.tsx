import { act, renderHook, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Conversation } from '../../ipc/bindings/Conversation';
import type { ConversationAnswer } from '../../ipc/bindings/ConversationAnswer';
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

describe('useConversation holding a copy', () => {
  it('should keep the held copy on screen as confirmed when the app answers unchanged', async () => {
    const held = makeConversation({ fetchedForUpdatedAt: '2026-06-01T00:00:00Z' });
    const fetch = vi.fn(({ heldUpdatedAt }: { heldUpdatedAt: string | null }): ConversationAnswer | Promise<ConversationAnswer> => (heldUpdatedAt === null ? new Promise<ConversationAnswer>(() => undefined) : { kind: 'unchanged' }));
    installTauriMocks({ get_cached_conversation: () => held, fetch_conversation: fetch });
    const { result, rerender } = renderHook(({ updatedAt }) => useConversation('t1', updatedAt), { initialProps: { updatedAt: '2026-06-01T00:00:00Z' } });
    await waitFor(() => expect(result.current.conversation).toEqual(held));
    expect(result.current.savedCopy).toBe(true);

    rerender({ updatedAt: '2026-06-01T00:01:00Z' });

    await waitFor(() => expect(result.current.savedCopy).toBe(false));
    expect(result.current.conversation).toEqual(held);
    expect(fetch).toHaveBeenLastCalledWith({ threadId: 't1', heldUpdatedAt: '2026-06-01T00:00:00Z', imageExpired: false });
  });

  it('should show the conversation when a repeated fetch finds the cache already filled, not stay on the loader', async () => {
    // The app answers unchanged only for the revision the caller holds. The saved copy was read before anything was stored.
    let stored: Conversation | null = null;
    installTauriMocks({
      get_cached_conversation: () => null,
      fetch_conversation: ({ heldUpdatedAt }): ConversationAnswer => {
        if (stored !== null && heldUpdatedAt === stored.fetchedForUpdatedAt) {
          return { kind: 'unchanged' };
        }
        stored = makeConversation({ fetchedForUpdatedAt: '2026-06-01T00:00:00Z' });
        return { kind: 'full', conversation: stored };
      },
    });

    const { result } = renderHook(() => useConversation('t1', '2026-06-01T00:00:00Z'), { wrapper: StrictMode });

    await waitFor(() => expect(result.current.conversation).not.toBeNull());
    expect(result.current.loading).toBe(false);
  });

  it('should never offer the held copy of one thread when fetching another', async () => {
    const fetch = vi.fn(({ threadId }: { threadId: string }) => makeConversation({ threadId }));
    installTauriMocks({
      get_cached_conversation: ({ threadId }) => makeConversation({ threadId, fetchedForUpdatedAt: '2026-06-01T00:00:00Z' }),
      fetch_conversation: fetch,
    });
    const { result, rerender } = renderHook(({ threadId }) => useConversation(threadId, '2026-06-01T00:00:00Z'), { initialProps: { threadId: 't1' } });
    await waitFor(() => expect(result.current.savedCopy).toBe(false));

    rerender({ threadId: 't2' });

    await waitFor(() => expect(fetch).toHaveBeenCalledWith({ threadId: 't2', heldUpdatedAt: null, imageExpired: false }));
  });
});

describe('useConversation after an image failed to load', () => {
  it('should keep the conversation confirmed when asking again fails', async () => {
    const shown = makeConversation();
    const fetch = vi.fn(({ imageExpired }: { imageExpired: boolean }) => (imageExpired ? Promise.reject({ kind: 'other', message: 'boom' }) : shown));
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetch });
    const { result } = renderHook(() => useConversation('t1', '2026-06-01T00:00:00Z'));
    await waitFor(() => expect(result.current.conversation).not.toBeNull());

    act(() => void result.current.reloadExpiredImages());

    await waitFor(() => expect(result.current.imageReloadEnded).toBe(1));
    expect(fetch).toHaveBeenLastCalledWith(expect.objectContaining({ imageExpired: true }));
    expect(result.current).toMatchObject({ conversation: shown, savedCopy: false, error: null });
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
