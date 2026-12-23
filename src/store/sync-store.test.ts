import { beforeEach, describe, expect, it } from 'vitest';
import type { SyncStatus } from '../ipc/bindings/SyncStatus';
import { emitMockEvent, installTauriMocks } from '../test/tauri-mocks';
import { selectFailingRetryAt, selectGithubUnavailableReason, selectShownRateLimit, selectSyncFailureBanner, useSyncStore } from './sync-store';
import { formatTime } from '../components/app-shell/format-time';

const idle: SyncStatus = { state: 'idle', lastUpdatedAt: '2026-01-01T00:00:00Z', firstSyncLeft: null };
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
    const failing: SyncStatus = { state: 'failing', retryAt: '2026-01-01T01:00:00Z', lastUpdatedAt: null, firstSyncLeft: null };
    const unreadable: SyncStatus = { state: 'signInUnreadable', lastUpdatedAt: null, firstSyncLeft: null };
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

describe('shown rate limit', () => {
  const NOW = Date.parse('2026-06-01T12:00:00Z');
  const PAST = '2026-06-01T11:59:00.000Z';
  const IN_A_MINUTE = '2026-06-01T12:01:00.000Z';
  const LATER = '2026-06-01T12:05:00.000Z';
  type Case = { hold?: string; waiters?: string[]; sync?: 'idle' | 'offline' | 'rateLimited' };
  const stateOf = ({ hold, waiters = [], sync = 'idle' }: Case) => ({
    rateLimitResumeAt: hold ?? null,
    rateLimitWaiters: new Map(waiters.map((time, index) => [`read:${index}`, time])),
    syncStatus: sync === 'rateLimited' ? ({ state: sync, lastUpdatedAt: null, firstSyncLeft: null, resumeAt: LATER } as const) : ({ state: sync, lastUpdatedAt: null, firstSyncLeft: null } as const),
  });

  it.each<[string, Case, string | null]>([
    ['nothing waits', {}, null],
    ['the hold is in force', { hold: IN_A_MINUTE }, IN_A_MINUTE],
    ['the hold has passed', { hold: PAST }, null],
    ['a read is still waiting after the hold passed', { hold: PAST, waiters: [PAST] }, PAST],
    ['several wait', { hold: IN_A_MINUTE, waiters: [LATER] }, LATER],
    ['the inbox sync is paused by the limit', { sync: 'rateLimited' }, LATER],
    ['the app is offline', { hold: IN_A_MINUTE, sync: 'offline' }, null],
  ])('should give the latest time anything waits for when %s', (_name, input, expected) => {
    expect(selectShownRateLimit(stateOf(input), NOW)).toBe(expected);
  });

  it.each<[string, Case, string | null]>([
    ['GitHub is reachable', {}, null],
    ['offline', { sync: 'offline' }, 'Unavailable offline'],
    ['offline with a hold in force', { hold: IN_A_MINUTE, sync: 'offline' }, 'Unavailable offline'],
    ['rate limited', { hold: IN_A_MINUTE }, `Unavailable until ${formatTime(IN_A_MINUTE)}`],
  ])('should give the reason GitHub is unavailable when %s', (_name, input, expected) => {
    expect(selectGithubUnavailableReason(stateOf(input), NOW, 'noInternet')).toBe(expected);
  });
});
