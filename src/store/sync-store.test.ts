import { beforeEach, describe, expect, it } from 'vitest';
import type { SyncStatus } from '../ipc/bindings/SyncStatus';
import { emitMockEvent, installTauriMocks } from '../test/tauri-mocks';
import { useSyncStore } from './sync-store';

const idle: SyncStatus = { state: 'idle', lastUpdatedAt: '2026-01-01T00:00:00Z' };
const offline: SyncStatus = { ...idle, state: 'offline' };

describe('sync store', () => {
  beforeEach(() => {
    useSyncStore.setState({ syncStatus: null });
  });

  it('should keep a status event that arrives before the initial load finishes', async () => {
    installTauriMocks({ get_inbox: () => ({ threads: [], sync: idle, rateLimitHold: null }) });
    await useSyncStore.getState().subscribe();
    await emitMockEvent('sync-status', offline);

    await useSyncStore.getState().load();

    expect(useSyncStore.getState().syncStatus).toEqual(offline);
  });
});
