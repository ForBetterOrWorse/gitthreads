import { renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { SyncStatus } from '../../ipc/bindings/SyncStatus';
import { installTauriMocks } from '../../test/tauri-mocks';
import { useConversation } from './use-conversation';

const idle: SyncStatus = { state: 'idle', lastUpdatedAt: null };

describe('useConversation', () => {
  it('should drop a session that ended without an error or an inbox reload', async () => {
    const getInbox = vi.fn(() => ({ threads: [], sync: idle }));
    const fetchConversation = vi.fn(() => Promise.reject({ kind: 'sessionEnded' }));
    installTauriMocks({ get_cached_conversation: () => null, fetch_conversation: fetchConversation, get_inbox: getInbox });

    const { result } = renderHook(() => useConversation('t1', '2026-06-01T00:00:00Z'));

    await waitFor(() => expect(fetchConversation).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current.error).toBeNull();
    expect(getInbox).not.toHaveBeenCalled();
  });
});
