import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Conversation } from '../../ipc/bindings/Conversation';
import { installTauriMocks } from '../../test/tauri-mocks';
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
