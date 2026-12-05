import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSyncStore } from '../store/sync-store';
import { useRateLimitHold, useShownRateLimit } from './use-rate-limit-hold';

const NOW = new Date('2026-06-01T12:00:00Z');
const IN_A_MINUTE = '2026-06-01T12:01:00.000Z';

describe('useRateLimitHold', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    useSyncStore.setState({ rateLimitResumeAt: null, rateLimitWaiters: new Map(), syncStatus: null });
  });

  it('should return the resume time until it passes, then null', () => {
    useSyncStore.setState({ rateLimitResumeAt: IN_A_MINUTE });
    const { result } = renderHook(() => useRateLimitHold());
    expect(result.current).toBe(IN_A_MINUTE);

    act(() => vi.advanceTimersByTime(60_000));

    expect(result.current).toBeNull();
  });

  it('should return null for a resume time already past', () => {
    useSyncStore.setState({ rateLimitResumeAt: '2026-06-01T11:59:00.000Z' });

    expect(renderHook(() => useRateLimitHold()).result.current).toBeNull();
  });
});

describe('useShownRateLimit', () => {
  const PAST = '2026-06-01T11:59:00.000Z';
  const LATER = '2026-06-01T12:05:00.000Z';

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    useSyncStore.setState({ rateLimitResumeAt: null, rateLimitWaiters: new Map(), syncStatus: null });
  });

  it.each<[string, { hold?: string; waiters?: string[]; sync?: 'idle' | 'offline' | 'rateLimited' }, string | null]>([
    ['nothing waits', {}, null],
    ['the hold is in force', { hold: IN_A_MINUTE }, IN_A_MINUTE],
    ['a read is still waiting after the hold passed', { hold: PAST, waiters: [PAST] }, PAST],
    ['several wait', { hold: IN_A_MINUTE, waiters: [LATER] }, LATER],
    ['the inbox sync is paused by the limit', { sync: 'rateLimited' }, LATER],
    ['the app is offline', { hold: IN_A_MINUTE, sync: 'offline' }, null],
  ])('should give the latest time anything waits for when %s', (_name, { hold, waiters = [], sync = 'idle' }, expected) => {
    useSyncStore.setState({
      rateLimitResumeAt: hold ?? null,
      rateLimitWaiters: new Map(waiters.map((time, index) => [`read:${index}`, time])),
      syncStatus: sync === 'rateLimited' ? { state: sync, lastUpdatedAt: null, resumeAt: LATER } : { state: sync, lastUpdatedAt: null },
    });

    expect(renderHook(() => useShownRateLimit()).result.current).toBe(expected);
  });
});
