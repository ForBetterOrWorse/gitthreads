import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatTime } from '../components/app-shell/format-time';
import { useSyncStore } from '../store/sync-store';
import { useGithubUnavailableReason, useShownRateLimit } from './use-rate-limit-hold';

const NOW = new Date('2026-06-01T12:00:00Z');
const IN_A_MINUTE = '2026-06-01T12:01:00.000Z';

describe('rate limit hooks', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    useSyncStore.setState({ rateLimitResumeAt: null, rateLimitWaiters: new Map(), syncStatus: null });
  });

  it('should show the gate hold until it passes, then null', () => {
    useSyncStore.setState({ rateLimitResumeAt: IN_A_MINUTE });
    const { result } = renderHook(() => useShownRateLimit());
    expect(result.current).toBe(IN_A_MINUTE);

    act(() => vi.advanceTimersByTime(60_000));

    expect(result.current).toBeNull();
  });

  it('should drop the unavailable reason when the gate hold passes', () => {
    useSyncStore.setState({ rateLimitResumeAt: IN_A_MINUTE });
    const { result } = renderHook(() => useGithubUnavailableReason());
    expect(result.current).toBe(`Unavailable until ${formatTime(IN_A_MINUTE)}`);

    act(() => vi.advanceTimersByTime(60_000));

    expect(result.current).toBeNull();
  });
});
