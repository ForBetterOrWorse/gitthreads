import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mock } from 'vitest';
import type { Inbox } from '../ipc/bindings/Inbox';
import type { ConversationError } from '../ipc/bindings/ConversationError';
import type { SyncStatus } from '../ipc/bindings/SyncStatus';
import { useSessionStore } from '../store/session-store';
import { useSyncStore } from '../store/sync-store';
import { installTauriMocks } from '../test/tauri-mocks';
import { MAX_AUTO_RETRIES, RATE_LIMIT_RETRY_FLOOR_MS, SERVER_ERROR_RETRY_FLOOR_MS, useGithubFetch } from './use-github-fetch';

const NOW = '2026-11-23T15:00:00Z';
const idle: SyncStatus = { state: 'idle', lastUpdatedAt: null };
const rateLimited = (resumeAt: string): ConversationError => ({ kind: 'rateLimited', resumeAt });

function signIn(authMethod: 'oauth' | 'pat') {
  useSessionStore.setState({ session: { status: 'signedIn', account: null, authMethod, tokenExpiresAt: null, mockMode: true } });
}

describe('useGithubFetch', () => {
  let getInbox: Mock<() => Inbox>;

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(NOW) });
    getInbox = vi.fn<() => Inbox>(() => ({ threads: [], sync: idle }));
    installTauriMocks({ get_inbox: getInbox });
    useSyncStore.setState({ syncStatus: null });
    useSessionStore.setState({ session: null });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('should drop a result for a key that is no longer requested', async () => {
    let resolveOld: (value: string) => void = () => undefined;
    const fetcher = vi.fn((key: string) => (key === 'old' ? new Promise<string>((resolve) => (resolveOld = resolve)) : Promise.resolve('new data')));

    const { result, rerender } = renderHook(({ key }) => useGithubFetch(key, fetcher), { initialProps: { key: 'old' } });
    rerender({ key: 'new' });
    await waitFor(() => expect(result.current.data).toBe('new data'));
    await act(async () => resolveOld('old data'));

    expect(result.current.data).toBe('new data');
  });

  it('should reload the inbox and show no error when the thread is gone', async () => {
    const fetcher = vi.fn(() => Promise.reject({ kind: 'gone' }));

    const { result } = renderHook(() => useGithubFetch('t1', fetcher));

    await waitFor(() => expect(getInbox).toHaveBeenCalledTimes(1));
    expect(result.current.error).toBeNull();
  });

  it('should show no error when the session ended', async () => {
    const fetcher = vi.fn(() => Promise.reject({ kind: 'sessionEnded' }));

    const { result } = renderHook(() => useGithubFetch('t1', fetcher));

    await waitFor(() => expect(fetcher).toHaveBeenCalled());
    await act(() => vi.advanceTimersByTimeAsync(20));
    expect(result.current.error).toBeNull();
    expect(getInbox).not.toHaveBeenCalled();
  });

  it('should fetch once when the app comes back online after an offline failure', async () => {
    useSyncStore.setState({ syncStatus: { state: 'offline', lastUpdatedAt: null } });
    const fetcher = vi.fn<() => Promise<string>>().mockRejectedValueOnce({ kind: 'offline' }).mockResolvedValue('loaded');
    const { result } = renderHook(() => useGithubFetch('t1', fetcher));
    await waitFor(() => expect(result.current.error).toEqual({ kind: 'offline' }));
    expect(fetcher).toHaveBeenCalledTimes(1);

    act(() => useSyncStore.setState({ syncStatus: idle }));

    await waitFor(() => expect(result.current.data).toBe('loaded'));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('should fetch once at the reset time after a rate limit, and not before', async () => {
    const resumeAt = new Date(Date.parse(NOW) + 5 * 60_000).toISOString();
    const fetcher = vi.fn<() => Promise<string>>().mockRejectedValueOnce(rateLimited(resumeAt)).mockResolvedValue('loaded');
    const { result } = renderHook(() => useGithubFetch('t1', fetcher));
    await waitFor(() => expect(result.current.autoRetryAt).toBe(resumeAt));

    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000 - 1_000));
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(2_000));

    await waitFor(() => expect(result.current.data).toBe('loaded'));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each<[string, () => ConversationError, number]>([
    ['rateLimited', () => rateLimited(new Date(Date.now()).toISOString()), RATE_LIMIT_RETRY_FLOOR_MS],
    ['serverError', () => ({ kind: 'serverError' }), SERVER_ERROR_RETRY_FLOOR_MS],
  ])('should wait at least the floor after %s, doubled per retry, and give up after the last automatic retry', async (kind, failure, floor) => {
    const fetcher = vi.fn<() => Promise<string>>().mockImplementation(() => Promise.reject(failure()));
    const { result } = renderHook(() => useGithubFetch('t1', fetcher));
    await waitFor(() => expect(result.current.autoRetryAt).not.toBeNull());

    for (let retries = 0; retries < MAX_AUTO_RETRIES; retries += 1) {
      const wait = floor * 2 ** retries;
      await act(() => vi.advanceTimersByTimeAsync(wait - 1_000));
      expect(fetcher).toHaveBeenCalledTimes(retries + 1);
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      expect(fetcher).toHaveBeenCalledTimes(retries + 2);
    }

    await waitFor(() => expect(result.current.error?.kind).toBe(kind));
    expect(result.current.autoRetryAt).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(60 * 60_000));
    expect(fetcher).toHaveBeenCalledTimes(MAX_AUTO_RETRIES + 1);
  });

  it('should fetch again when the sign-in method changes after a restricted failure', async () => {
    signIn('oauth');
    const fetcher = vi.fn<() => Promise<string>>().mockRejectedValueOnce({ kind: 'restricted', org: 'acme' }).mockResolvedValue('loaded');
    const { result } = renderHook(() => useGithubFetch('t1', fetcher));
    await waitFor(() => expect(result.current.error?.kind).toBe('restricted'));

    act(() => signIn('pat'));

    await waitFor(() => expect(result.current.data).toBe('loaded'));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('should report that the reader retried, and not an automatic fetch', async () => {
    const fetcher = vi.fn<() => Promise<string>>().mockRejectedValueOnce({ kind: 'other', message: 'boom' }).mockResolvedValue('loaded');
    const { result } = renderHook(() => useGithubFetch('t1', fetcher));
    await waitFor(() => expect(result.current.error?.kind).toBe('other'));
    expect(result.current.retriedByReader).toBe(false);

    act(() => result.current.retry());

    await waitFor(() => expect(result.current.data).toBe('loaded'));
    expect(result.current.retriedByReader).toBe(true);
  });

  it('should fetch again when the revision changes', async () => {
    const fetcher = vi.fn<() => Promise<string>>().mockResolvedValueOnce('first').mockResolvedValue('second');
    const { result, rerender } = renderHook(({ revision }) => useGithubFetch('t1', fetcher, { revision }), { initialProps: { revision: 'a' } });
    await waitFor(() => expect(result.current.data).toBe('first'));

    rerender({ revision: 'b' });

    await waitFor(() => expect(result.current.data).toBe('second'));
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
