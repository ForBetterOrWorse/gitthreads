import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConversationError } from '../ipc/bindings/ConversationError';
import { isConversationError } from '../ipc/commands';
import { useInboxStore } from '../store/inbox-store';
import { useSessionStore } from '../store/session-store';
import { useSyncStore } from '../store/sync-store';

/** `gone` never reaches the UI as an error, because the hook reloads the inbox instead. `sessionEnded` never does either, because the app shows the sign-in screen. */
export type FetchError = Exclude<ConversationError, { kind: 'gone' | 'sessionEnded' }>;

/** Automatic retries per key, after a rate limit or a server error. After the last one, the message offers Open on GitHub for a rate limit and Try again for a server error. */
export const MAX_AUTO_RETRIES = 3;
/** A retry after a rate limit waits for GitHub's time and at least this long, doubled per retry (1, 2, then 4 minutes), so a missing or early time from GitHub never causes fast repeats. */
export const RATE_LIMIT_RETRY_FLOOR_MS = 60_000;
/** A retry after a server error waits this long, doubled per retry (15, 30, then 60 seconds): long enough for a short GitHub outage to pass, short enough that the reader is still looking. */
export const SERVER_ERROR_RETRY_FLOOR_MS = 15_000;

type Settled<T> = { key: string; data: T | null; error: FetchError | null; autoRetryAt: string | null; byReader: boolean };

export type UseGithubFetchResult<T> = {
  /** The latest result for the current key. It is `null` for a different key, so another key's data never shows. A failed refetch keeps the last data for the same key. */
  data: T | null;
  error: FetchError | null;
  /** True until the first result or failure for the current key. */
  loading: boolean;
  /** When a fetch that hit a rate limit or a server error will run again on its own, as an ISO time. `null` when it will not. */
  autoRetryAt: string | null;
  /** A reader's Try again. It fetches now and clears the error while it runs. */
  retry: () => void;
  /** The last result came from `retry`. */
  retriedByReader: boolean;
};

/**
 * Fetches `fetcher(key)` and applies the rules every GitHub read shares. A result for a key that is no longer
 * requested is dropped. `gone` reloads the inbox and `sessionEnded` waits for the sign-in screen, and neither is
 * an error. After `offline` it fetches again when the app is back online, and after `restricted` when the
 * sign-in method changes. After a rate limit or a server error it fetches again on its own up to `MAX_AUTO_RETRIES` times per key.
 * A change of `revision` fetches again. A rejection that is not a `ConversationError` is a bug and is rethrown.
 */
export function useGithubFetch<T>(key: string | null, fetcher: (key: string) => Promise<T>, options: { revision?: unknown } = {}): UseGithubFetchResult<T> {
  const { revision } = options;
  const [settled, setSettled] = useState<Settled<T> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const offline = useSyncStore((state) => state.syncStatus?.state === 'offline');
  const wasOffline = useRef(offline);
  const authMethod = useSessionStore((state) => state.session?.authMethod ?? null);
  const lastAuthMethod = useRef(authMethod);
  const autoRetries = useRef({ key, count: 0 });
  const readerAttempt = useRef<{ key: string | null; revision: unknown; attempt: number } | null>(null);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  useEffect(() => {
    if (key === null) {
      return;
    }
    let stale = false;
    const id = key;
    if (autoRetries.current.key !== id) {
      autoRetries.current = { key: id, count: 0 };
    }
    const reader = readerAttempt.current;
    const byReader = reader !== null && reader.key === id && reader.revision === revision && reader.attempt === attempt;

    function nextAutoRetryAt(reason: FetchError): string | null {
      if ((reason.kind !== 'rateLimited' && reason.kind !== 'serverError') || autoRetries.current.count >= MAX_AUTO_RETRIES) {
        return null;
      }
      const backoff = 2 ** autoRetries.current.count;
      if (reason.kind === 'serverError') {
        return new Date(Date.now() + SERVER_ERROR_RETRY_FLOOR_MS * backoff).toISOString();
      }
      return new Date(Math.max(Date.parse(reason.resumeAt), Date.now() + RATE_LIMIT_RETRY_FLOOR_MS * backoff)).toISOString();
    }

    fetcherRef.current(id).then(
      (data) => {
        if (!stale) {
          setSettled({ key: id, data, error: null, autoRetryAt: null, byReader });
        }
      },
      (reason: unknown) => {
        if (!isConversationError(reason)) {
          throw reason;
        }
        if (stale) {
          return;
        }
        if (reason.kind === 'gone') {
          // The thread left the local data before the inbox update reached the webview, so reload the inbox, which drops the thread and its pane.
          useInboxStore
            .getState()
            .load()
            .catch(() => undefined);
          return;
        }
        if (reason.kind === 'sessionEnded') {
          // The session is already `tokenInvalid` or signed out, so the sign-in screen replaces the app.
          return;
        }
        const autoRetryAt = nextAutoRetryAt(reason);
        setSettled((previous) => ({ data: previous?.key === id ? previous.data : null, key: id, error: reason, autoRetryAt, byReader }));
      }
    );
    return () => {
      stale = true;
    };
  }, [key, revision, attempt]);

  const refetch = useCallback(() => {
    setSettled((previous) => (previous ? { ...previous, error: null, autoRetryAt: null } : previous));
    setAttempt((value) => value + 1);
  }, []);

  const retry = useCallback(() => {
    readerAttempt.current = { key, revision, attempt: attempt + 1 };
    refetch();
  }, [key, revision, attempt, refetch]);

  const own = settled !== null && settled.key === key ? settled : null;
  const data = own?.data ?? null;
  const error = own?.error ?? null;
  const autoRetryAt = error ? (own?.autoRetryAt ?? null) : null;

  useEffect(() => {
    if (autoRetryAt === null) {
      return;
    }
    const timer = setTimeout(
      () => {
        autoRetries.current.count += 1;
        refetch();
      },
      Math.max(0, Date.parse(autoRetryAt) - Date.now())
    );
    return () => clearTimeout(timer);
  }, [autoRetryAt, refetch]);

  useEffect(() => {
    const cameBackOnline = wasOffline.current && !offline;
    wasOffline.current = offline;
    if (cameBackOnline && error?.kind === 'offline') {
      refetch();
    }
  }, [offline, error, refetch]);

  // Switching to a token is the way out of a restricted org, so the fetch runs again once it happens.
  useEffect(() => {
    const switched = lastAuthMethod.current !== authMethod;
    lastAuthMethod.current = authMethod;
    if (switched && error?.kind === 'restricted') {
      refetch();
    }
  }, [authMethod, error, refetch]);

  return { data, error, loading: key !== null && data === null && error === null, autoRetryAt, retry, retriedByReader: own?.byReader ?? false };
}
