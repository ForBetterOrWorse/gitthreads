import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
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

  it('should not call a freshly fetched conversation a saved copy', async () => {
    installTauriMocks({ get_cached_conversation: () => makeConversation({ state: 'open' }), fetch_conversation: () => makeConversation({ state: 'merged' }) });

    const { result } = renderHook(() => useConversation('t1', '2026-06-01T00:00:00Z'));

    await waitFor(() => expect(result.current.conversation).toMatchObject({ state: 'merged' }));
    expect(result.current.savedCopy).toBe(false);
  });
});
