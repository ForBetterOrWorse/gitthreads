import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import type { Inbox } from '../ipc/bindings/Inbox';
import type { ConversationError } from '../ipc/bindings/ConversationError';
import type { SyncStatus } from '../ipc/bindings/SyncStatus';
import { useSessionStore } from '../store/session-store';
import { useSyncStore } from '../store/sync-store';
import { installTauriMocks } from '../test/tauri-mocks';
import { resetRetryBudgets } from './retry-budget';
import { useGithubFetch } from './use-github-fetch';

const NOW = '2026-11-23T15:00:00Z';
const idle: SyncStatus = { state: 'idle', lastUpdatedAt: null, firstSyncLeft: null };
const fetchName = 'conversation';
const rateLimited = (resumeAt: string): ConversationError => ({ kind: 'rateLimited', resumeAt });

function signIn(authMethod: 'oauth' | 'pat') {
  useSessionStore.setState({ session: { status: 'signedIn', account: null, authMethod, tokenExpiresAt: null, mockMode: true } });
}

describe('useGithubFetch', () => {
  let getInbox: Mock<() => Inbox>;

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(NOW) });
    getInbox = vi.fn<() => Inbox>(() => ({ threads: [], sync: idle, rateLimitHold: null, queueFailing: { kinds: [], autoDone: false, retryAt: null } }));
    installTauriMocks({ get_inbox: getInbox });
    useSyncStore.setState({ syncStatus: null, rateLimitWaiters: new Map() });
    useSessionStore.setState({ session: null });
    resetRetryBudgets();
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('should drop a result for a key that is no longer requested', async () => {
    let resolveOld: (value: string) => void = () => undefined;
    const fetcher = vi.fn((key: string) => (key === 'old' ? new Promise<string>((resolve) => (resolveOld = resolve)) : Promise.resolve('new data')));

    const { result, rerender } = renderHook(({ key }) => useGithubFetch(key, fetcher, { fetchName }), { initialProps: { key: 'old' } });
    rerender({ key: 'new' });
    await waitFor(() => expect(result.current.data).toBe('new data'));
    await act(async () => resolveOld('old data'));

    expect(result.current.data).toBe('new data');
  });

  it('should reload the inbox and show no error when the thread is gone', async () => {
    const fetcher = vi.fn(() => Promise.reject({ kind: 'gone' }));

    const { result } = renderHook(() => useGithubFetch('t1', fetcher, { fetchName }));

    await waitFor(() => expect(getInbox).toHaveBeenCalledTimes(1));
    expect(result.current.error).toBeNull();
  });

  it('should show no error when the session ended', async () => {
    const fetcher = vi.fn(() => Promise.reject({ kind: 'sessionEnded' }));

    const { result } = renderHook(() => useGithubFetch('t1', fetcher, { fetchName }));

    await waitFor(() => expect(fetcher).toHaveBeenCalled());
    await act(() => vi.advanceTimersByTimeAsync(20));
    expect(result.current.error).toBeNull();
    expect(getInbox).not.toHaveBeenCalled();
  });

  it('should show no error for an unreadable sign-in, and fetch again when the next sync is good', async () => {
    useSyncStore.setState({ syncStatus: { state: 'signInUnreadable', lastUpdatedAt: null, firstSyncLeft: null } });
    const fetcher = vi.fn<() => Promise<string>>().mockRejectedValueOnce({ kind: 'signInUnreadable' }).mockResolvedValue('loaded');
    const { result } = renderHook(() => useGithubFetch('t1', fetcher, { fetchName }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    await act(() => vi.advanceTimersByTimeAsync(20));
    expect(result.current.error).toBeNull();
    expect(result.current.retriesUsedUp).toBe(false);

    act(() => useSyncStore.getState().setSyncStatus({ state: 'syncing', lastUpdatedAt: null, firstSyncLeft: null }));
    expect(fetcher).toHaveBeenCalledTimes(1);
    act(() => useSyncStore.getState().setSyncStatus(idle));

    await waitFor(() => expect(result.current.data).toBe('loaded'));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('should not spend the retry budget on an unreadable sign-in', async () => {
    useSyncStore.setState({ syncStatus: { state: 'signInUnreadable', lastUpdatedAt: null, firstSyncLeft: null } });
    const fetcher = vi.fn<() => Promise<string>>().mockRejectedValue({ kind: 'signInUnreadable' });
    const { result } = renderHook(() => useGithubFetch('t1', fetcher, { fetchName }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    for (let round = 0; round < 4; round += 1) {
      act(() => useSyncStore.getState().setSyncStatus(idle));
      await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(round + 2));
      act(() => useSyncStore.getState().setSyncStatus({ state: 'signInUnreadable', lastUpdatedAt: null, firstSyncLeft: null }));
    }

    expect(result.current.retriesUsedUp).toBe(false);
  });

  it('should fetch once when the app comes back online after an offline failure', async () => {
    useSyncStore.setState({ syncStatus: { state: 'offline', lastUpdatedAt: null, firstSyncLeft: null } });
    const fetcher = vi.fn<() => Promise<string>>().mockRejectedValueOnce({ kind: 'offline' }).mockResolvedValue('loaded');
    const { result } = renderHook(() => useGithubFetch('t1', fetcher, { fetchName }));
    await waitFor(() => expect(result.current.error).toEqual({ kind: 'offline' }));
    expect(fetcher).toHaveBeenCalledTimes(1);

    act(() => useSyncStore.setState({ syncStatus: idle }));

    await waitFor(() => expect(result.current.data).toBe('loaded'));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('should fetch once at the reset time after a rate limit, and not before', async () => {
    const resumeAt = new Date(Date.parse(NOW) + 5 * 60_000).toISOString();
    const fetcher = vi.fn<() => Promise<string>>().mockRejectedValueOnce(rateLimited(resumeAt)).mockResolvedValue('loaded');
    const { result } = renderHook(() => useGithubFetch('t1', fetcher, { fetchName }));
    await waitFor(() => expect(result.current.autoRetryAt).toBe(resumeAt));

    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000 - 1_000));
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(2_000));

    await waitFor(() => expect(result.current.data).toBe('loaded'));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  const SECOND = 1_000;
  const failing = (failure: () => ConversationError) => vi.fn<() => Promise<string>>().mockImplementation(() => Promise.reject(failure()));
  const secondsUntil = (iso: string | null) => (Date.parse(iso as string) - Date.now()) / SECOND;

  it.each<[string, () => ConversationError, number[]]>([
    ['serverError', () => ({ kind: 'serverError' }), [15, 30, 60, 120, 240, 300]],
    // The gate's time already holds the backoff, so the read waits exactly for it.
    ['rateLimited', () => rateLimited(new Date(Date.now() + 90 * SECOND).toISOString()), [90, 90, 90, 90, 90, 90]],
  ])('should retry after %s on its own six times, then be used up', async (kind, failure, waits) => {
    const fetcher = failing(failure);
    const { result } = renderHook(() => useGithubFetch('t1', fetcher, { fetchName }));

    for (let failures = 1; failures <= 6; failures += 1) {
      await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(failures));
      await waitFor(() => expect(result.current.error?.kind).toBe(kind));
      expect(secondsUntil(result.current.autoRetryAt)).toBeCloseTo(waits[failures - 1], 0);
      expect(result.current.retriesUsedUp).toBe(false);
      await act(() => vi.advanceTimersByTimeAsync(waits[failures - 1] * SECOND + 50));
    }

    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(7));
    await waitFor(() => expect(result.current.retriesUsedUp).toBe(true));
    expect(result.current.autoRetryAt).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(60 * 60_000));
    expect(fetcher).toHaveBeenCalledTimes(7);
  });

  it('should count as waiting on the rate limit until its retry is answered', async () => {
    const resumeAt = new Date(Date.now() + 60 * SECOND).toISOString();
    let resolveRetry!: (value: string) => void;
    const fetcher = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(rateLimited(resumeAt))
      .mockReturnValueOnce(
        new Promise<string>((resolve) => {
          resolveRetry = resolve;
        })
      );
    renderHook(() => useGithubFetch('t1', fetcher, { fetchName }));
    const waiters = () => [...useSyncStore.getState().rateLimitWaiters.values()];
    await waitFor(() => expect(waiters()).toEqual([resumeAt]));

    await act(() => vi.advanceTimersByTimeAsync(60 * SECOND + 50));
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(waiters()).toEqual([resumeAt]);

    await act(async () => resolveRetry('loaded'));
    expect(waiters()).toEqual([]);
  });

  it('should offer Try again at once after other, and use it up after the fourth failure', async () => {
    const fetcher = failing(() => ({ kind: 'other', message: 'boom' }));
    const { result } = renderHook(() => useGithubFetch('t1', fetcher, { fetchName }));

    for (let failures = 1; failures <= 3; failures += 1) {
      await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(failures));
      await waitFor(() => expect(result.current.error?.kind).toBe('other'));
      expect(result.current.autoRetryAt).toBeNull();
      expect(result.current.retriesUsedUp).toBe(false);
      act(() => result.current.retry());
    }

    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(4));
    await waitFor(() => expect(result.current.retriesUsedUp).toBe(true));
  });

  it('should keep the wait when the reader switches to another thread and back', async () => {
    const fetcher = failing(() => ({ kind: 'serverError' }));
    const { result, rerender } = renderHook(({ key }) => useGithubFetch(key, fetcher, { fetchName }), { initialProps: { key: 't1' } });
    await waitFor(() => expect(result.current.autoRetryAt).not.toBeNull());
    const before = result.current.autoRetryAt;

    rerender({ key: 't2' });
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    rerender({ key: 't1' });

    await waitFor(() => expect(result.current.autoRetryAt).toBe(before));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('should send no fetch for a press while an automatic retry is scheduled', async () => {
    const fetcher = failing(() => ({ kind: 'serverError' }));
    const { result } = renderHook(() => useGithubFetch('t1', fetcher, { fetchName }));
    await waitFor(() => expect(result.current.autoRetryAt).not.toBeNull());

    act(() => result.current.retry());
    await act(() => vi.advanceTimersByTimeAsync(10 * SECOND));

    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('should clear the budget on a success', async () => {
    const fetcher = vi.fn<() => Promise<string>>().mockRejectedValueOnce({ kind: 'serverError' }).mockResolvedValueOnce('loaded').mockRejectedValue({ kind: 'serverError' });
    const { result, rerender } = renderHook(({ revision }) => useGithubFetch('t1', fetcher, { fetchName, revision }), { initialProps: { revision: 'a' } });
    await act(() => vi.advanceTimersByTimeAsync(15 * SECOND + 50));
    await waitFor(() => expect(result.current.data).toBe('loaded'));

    rerender({ revision: 'b' });

    await waitFor(() => expect(result.current.error?.kind).toBe('serverError'));
    expect(secondsUntil(result.current.autoRetryAt)).toBeCloseTo(15, 0);
  });

  it('should start a fresh budget thirty minutes after the last failure', async () => {
    const fetcher = failing(() => ({ kind: 'serverError' }));
    const { result, unmount } = renderHook(() => useGithubFetch('t1', fetcher, { fetchName }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.autoRetryAt).not.toBeNull());
    unmount();

    await act(() => vi.advanceTimersByTimeAsync(31 * 60_000));
    const view = renderHook(() => useGithubFetch('t1', fetcher, { fetchName }));

    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(view.result.current.autoRetryAt).not.toBeNull());
    expect(secondsUntil(view.result.current.autoRetryAt)).toBeCloseTo(15, 0);
  });

  it('should fetch again when the sign-in method changes after a restricted failure', async () => {
    signIn('oauth');
    const fetcher = vi.fn<() => Promise<string>>().mockRejectedValueOnce({ kind: 'restricted', org: 'acme' }).mockResolvedValue('loaded');
    const { result } = renderHook(() => useGithubFetch('t1', fetcher, { fetchName }));
    await waitFor(() => expect(result.current.error?.kind).toBe('restricted'));

    act(() => signIn('pat'));

    await waitFor(() => expect(result.current.data).toBe('loaded'));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('should report that the reader retried, and not an automatic fetch', async () => {
    const fetcher = vi.fn<() => Promise<string>>().mockRejectedValueOnce({ kind: 'other', message: 'boom' }).mockResolvedValue('loaded');
    const { result } = renderHook(() => useGithubFetch('t1', fetcher, { fetchName }));
    await waitFor(() => expect(result.current.error?.kind).toBe('other'));
    expect(result.current.retriedByReader).toBe(false);

    act(() => result.current.retry());

    await waitFor(() => expect(result.current.data).toBe('loaded'));
    expect(result.current.retriedByReader).toBe(true);
  });

  it('should count no try for a failed quiet fetch, and allow no other until a normal fetch succeeds', async () => {
    const fetcher = vi.fn<() => Promise<string>>().mockResolvedValueOnce('first').mockRejectedValueOnce({ kind: 'serverError' }).mockResolvedValue('second');
    const { result, rerender } = renderHook(({ revision }) => useGithubFetch('t1', fetcher, { fetchName, revision }), { initialProps: { revision: 'a' } });
    await waitFor(() => expect(result.current.data).toBe('first'));

    await act(async () => void result.current.refetchQuietly());
    expect(result.current).toMatchObject({ data: 'first', error: null, autoRetryAt: null });
    let allowed = true;
    act(() => void (allowed = result.current.refetchQuietly()));
    expect(allowed).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(2);

    // A counted server error would hold this fetch back until its wait ran out.
    rerender({ revision: 'b' });
    await waitFor(() => expect(result.current.data).toBe('second'));
    await act(async () => void (allowed = result.current.refetchQuietly()));
    expect(allowed).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(4);
  });

  it('should allow a quiet fetch again when the key is reopened after one failed', async () => {
    const fetcher = vi.fn((key: string, quiet?: boolean) => (quiet ? Promise.reject({ kind: 'offline' }) : Promise.resolve(key)));
    const { result, rerender } = renderHook(({ key }) => useGithubFetch(key, fetcher, { fetchName }), { initialProps: { key: 't1' as string | null } });
    await waitFor(() => expect(result.current.data).toBe('t1'));
    await act(async () => void result.current.refetchQuietly());

    rerender({ key: null });
    rerender({ key: 't1' });

    let allowed = false;
    await act(async () => void (allowed = result.current.refetchQuietly()));
    expect(allowed).toBe(true);
  });

  it.each([
    { change: 'key', next: { key: 't2', revision: 'a' } },
    { change: 'revision', next: { key: 't1', revision: 'b' } },
  ])('should drop a quiet result after the $change changes', async ({ next }) => {
    let resolveQuiet: (value: string) => void = () => undefined;
    const fetcher = vi.fn((key: string, quiet?: boolean) => (quiet ? new Promise<string>((resolve) => (resolveQuiet = resolve)) : Promise.resolve(`data for ${key}`)));
    const { result, rerender } = renderHook(({ key, revision }) => useGithubFetch(key, fetcher, { fetchName, revision }), { initialProps: { key: 't1', revision: 'a' } });
    await waitFor(() => expect(result.current.data).toBe('data for t1'));
    act(() => void result.current.refetchQuietly());

    rerender(next);
    await waitFor(() => expect(result.current.data).toBe(`data for ${next.key}`));
    await act(async () => resolveQuiet('stale data'));

    expect(result.current.data).toBe(`data for ${next.key}`);
  });

  it('should fetch again when the revision changes', async () => {
    const fetcher = vi.fn<() => Promise<string>>().mockResolvedValueOnce('first').mockResolvedValue('second');
    const { result, rerender } = renderHook(({ revision }) => useGithubFetch('t1', fetcher, { fetchName, revision }), { initialProps: { revision: 'a' } });
    await waitFor(() => expect(result.current.data).toBe('first'));

    rerender({ revision: 'b' });

    await waitFor(() => expect(result.current.data).toBe('second'));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
