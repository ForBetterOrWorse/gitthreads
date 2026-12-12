import { beforeEach, describe, expect, it } from 'vitest';
import type { SyncStatus } from '../ipc/bindings/SyncStatus';
import { emitMockEvent, installTauriMocks } from '../test/tauri-mocks';
import { selectFailingRetryAt, selectSyncFailureBanner, useSyncStore } from './sync-store';

const idle: SyncStatus = { state: 'idle', lastUpdatedAt: '2026-01-01T00:00:00Z' };
const offline: SyncStatus = { ...idle, state: 'offline' };

describe('sync store', () => {
  beforeEach(() => {
    useSyncStore.setState({ syncStatus: null, lastFailure: null });
  });

  it('should keep a status event that arrives before the launch snapshot is applied', async () => {
    installTauriMocks({});
    await useSyncStore.getState().subscribe();
    await emitMockEvent('sync-status', offline);

    useSyncStore.getState().applySnapshot({ sync: idle, rateLimitHold: null });

    expect(useSyncStore.getState().syncStatus).toEqual(offline);
  });

  describe('sync failure banner', () => {
    const failing: SyncStatus = { state: 'failing', retryAt: '2026-01-01T01:00:00Z', lastUpdatedAt: null };
    const unreadable: SyncStatus = { state: 'signInUnreadable', lastUpdatedAt: null };
    const syncing: SyncStatus = { ...idle, state: 'syncing' };
    const banner = () => selectSyncFailureBanner(useSyncStore.getState());

    it.each([
      ['failing', failing],
      ['signInUnreadable', unreadable],
    ])('should keep the %s banner while the retry runs and drop it when the sync is idle', (kind, failure) => {
      const { setSyncStatus } = useSyncStore.getState();
      setSyncStatus(failure);
      setSyncStatus(syncing);
      expect(banner()).toBe(kind);

      setSyncStatus(idle);
      expect(banner()).toBe('none');
    });

    it.each([
      ['offline', offline],
      ['idle', idle],
    ])('should drop the banner when the retry ends %s', (_name, settled) => {
      const { setSyncStatus } = useSyncStore.getState();
      setSyncStatus(failing);
      setSyncStatus(syncing);
      setSyncStatus(settled);
      setSyncStatus(syncing);

      expect(banner()).toBe('none');
    });

    it('should show no banner for a sync that never failed', () => {
      useSyncStore.getState().setSyncStatus(syncing);

      expect(banner()).toBe('none');
    });

    it('should keep the failing time through the retry', () => {
      const { setSyncStatus } = useSyncStore.getState();
      setSyncStatus(failing);
      setSyncStatus(syncing);

      expect(selectFailingRetryAt(useSyncStore.getState())).toBe('2026-01-01T01:00:00Z');
    });
  });
});
