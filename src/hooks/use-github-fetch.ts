import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ConversationError } from '../ipc/bindings/ConversationError';
import { isConversationError } from '../ipc/commands';
import { useInboxStore } from '../store/inbox-store';
import { useSessionStore } from '../store/session-store';
import { useSyncStore } from '../store/sync-store';
import { type BudgetEntry, clearBudget, fetchStep, isWaiting, readBudget, recordFailure } from './retry-budget';

/** `gone` never reaches the UI as an error, because the hook reloads the inbox instead. `sessionEnded` never does either, because the app shows the sign-in screen, and neither does `signInUnreadable`, because the app banner states it. */
export type FetchError = Exclude<ConversationError, { kind: 'gone' | 'sessionEnded' | 'signInUnreadable' }>;

type Settled<T> = {
  key: string;
  data: T | null;
  error: FetchError | null;
  autoRetryAt: string | null;
  retriesUsedUp: boolean;
  /** The time the read retries after a rate limit. It stays set while that retry runs, and clears once GitHub answers it or the tries are used up. */
  rateLimitRetryAt: string | null;
  byReader: boolean;
  /** The read hit a saved sign-in the app can't read, so it waits for the next good sync. */
  waitingForSignIn?: boolean;
};

export type UseGithubFetchResult<T> = {
  /** The read hit a saved sign-in the app can't read and waits for the next good sync. It is no error, since the app banner states the cause. */
  waitingForSignIn: boolean;
  /** The latest result for the current key. It is `null` for a different key, so another key's data never shows. A failed refetch keeps the last data for the same key. */
  data: T | null;
  error: FetchError | null;
  /** True until the first result or failure for the current key. */
  loading: boolean;
  /** When a fetch that hit a rate limit or a server error will run again on its own, as an ISO time. `null` when it will not. */
  autoRetryAt: string | null;
  /** The budget for this thread and fetch is spent, so the message offers Open on GitHub. */
  retriesUsedUp: boolean;
  /** A reader's Try again. It fetches now and clears the error while it runs. It does nothing while an automatic retry is scheduled. */
  retry: () => void;
  /** The last result came from `retry`. */
  retriedByReader: boolean;
  /**
   * Fetches again for a reason the reader didn't raise, passing `quiet` to the fetcher. A success replaces the data. A
   * failure changes nothing: no error, and no try counted. Only one runs at a time for a key and revision. It returns
   * whether one is now running. After one fails, none starts until the key changes or a normal fetch succeeds, so an
   * outage costs one request however often the reason comes up.
   */
  refetchQuietly: () => boolean;
  /** Goes up each time a quiet fetch ends, in the same render as its data, so a caller can see what it changed. */
  quietEnded: number;
};

/**
 * Fetches `fetcher(key)` and applies the rules every GitHub read shares. A result for a key that is no longer
 * requested is dropped. `gone` reloads the inbox and `sessionEnded` waits for the sign-in screen, and neither is
 * an error. A saved sign-in the app can't read is no error either, since the app banner states it, and it does not count toward the budget. The read
 * fetches again when the next sync succeeds. After `offline` it fetches again when the app is back online, and after `restricted` when the
 * sign-in method changes. Every other failure counts toward one budget per `fetchName` and key, which automatic
 * retries and the reader's Try again share and which survives switching keys (see `retry-budget.ts`). A change of `revision` fetches again. A rejection that is not a `ConversationError` is a bug and is rethrown.
 */
export function useGithubFetch<T>(key: string | null, fetcher: (key: string, quiet?: boolean) => Promise<T>, options: { fetchName: string; revision?: unknown }): UseGithubFetchResult<T> {
  const { fetchName, revision } = options;
  const [settled, setSettled] = useState<Settled<T> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const offline = useSyncStore((state) => state.syncStatus?.state === 'offline');
  const syncState = useSyncStore((state) => state.syncStatus?.state);
  const sawSignInUnreadable = useRef(false);
  const wasOffline = useRef(offline);
  const authMethod = useSessionStore((state) => state.session?.authMethod ?? null);
  const lastAuthMethod = useRef(authMethod);
  const lastAttempt = useRef(0);
  const readerAttempt = useRef<{ key: string | null; revision: unknown; attempt: number } | null>(null);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;
  // The key whose quiet fetch failed.
  const quietFailedKey = useRef<string | null>(null);

  useEffect(() => {
    if (key === null) {
      return;
    }
    let stale = false;
    const id = key;
    const explicit = attempt !== lastAttempt.current;
    lastAttempt.current = attempt;
    const entry = readBudget<FetchError>(fetchName, id, Date.now());
    if (!explicit && entry !== null && (entry.usedUp || isWaiting(entry, Date.now()))) {
      // Coming back to a thread, or a new revision, must not skip the wait or the limit.
      setSettled((previous) => ({ ...fromEntry(entry), key: id, data: previous?.key === id ? previous.data : null, byReader: false }));
      return;
    }
    const reader = readerAttempt.current;
    const byReader = reader !== null && reader.key === id && reader.revision === revision && reader.attempt === attempt;

    fetcherRef.current(id).then(
      (data) => {
        if (!stale) {
          clearBudget(fetchName, id);
          quietFailedKey.current = null;
          setSettled({ key: id, data, error: null, autoRetryAt: null, retriesUsedUp: false, rateLimitRetryAt: null, byReader });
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
        if (reason.kind === 'signInUnreadable') {
          setSettled((previous) => ({ data: previous?.key === id ? previous.data : null, key: id, error: null, autoRetryAt: null, retriesUsedUp: false, rateLimitRetryAt: null, byReader, waitingForSignIn: true }));
          return;
        }
        const counted = budgetKind(reason);
        const now = Date.now();
        const tracking =
          counted === null
            ? { autoRetryAt: null, retriesUsedUp: false, rateLimitRetryAt: null }
            : fromEntry(recordFailure(fetchName, id, (failures) => fetchStep(counted, failures, reason.kind === 'rateLimited' ? Date.parse(reason.resumeAt) : null, now), reason, now));
        setSettled((previous) => ({ data: previous?.key === id ? previous.data : null, key: id, error: reason, ...tracking, byReader }));
      }
    );
    return () => {
      stale = true;
    };
  }, [key, fetchName, revision, attempt]);

  const refetch = useCallback(() => {
    setSettled((previous) => (previous ? { ...previous, error: null, autoRetryAt: null, waitingForSignIn: false } : previous));
    setAttempt((value) => value + 1);
  }, []);

  const retry = useCallback(() => {
    if (key === null || isWaiting(readBudget(fetchName, key, Date.now()), Date.now())) {
      return;
    }
    readerAttempt.current = { key, revision, attempt: attempt + 1 };
    refetch();
  }, [key, fetchName, revision, attempt, refetch]);

  // Names the running quiet fetch. A new key or revision forgets it, so its result is dropped.
  const quietRun = useRef<object | null>(null);
  useEffect(
    () => () => {
      quietRun.current = null;
    },
    [key, fetchName, revision]
  );

  const [quietEnded, setQuietEnded] = useState(0);
  useEffect(
    () => () => {
      quietFailedKey.current = null;
    },
    [key, fetchName]
  );

  const refetchQuietly = useCallback(() => {
    if (key === null || quietFailedKey.current === key) {
      return false;
    }
    if (quietRun.current !== null) {
      return true;
    }
    const run = {};
    quietRun.current = run;
    fetcherRef.current(key, true).then(
      (data) => {
        if (quietRun.current === run) {
          quietRun.current = null;
          clearBudget(fetchName, key);
          setSettled({ key, data, error: null, autoRetryAt: null, retriesUsedUp: false, rateLimitRetryAt: null, byReader: false });
          setQuietEnded((count) => count + 1);
        }
      },
      (reason: unknown) => {
        const current = quietRun.current === run;
        if (current) {
          quietRun.current = null;
        }
        if (!isConversationError(reason)) {
          throw reason;
        }
        // Set even for a dropped result, because the request still failed.
        quietFailedKey.current = key;
        if (current) {
          setQuietEnded((count) => count + 1);
        }
      }
    );
    return true;
  }, [key, fetchName]);

  const own = settled !== null && settled.key === key ? settled : null;
  const data = own?.data ?? null;
  const error = own?.error ?? null;
  const autoRetryAt = error ? (own?.autoRetryAt ?? null) : null;
  const retriesUsedUp = error !== null && (own?.retriesUsedUp ?? false);
  const rateLimitRetryAt = own?.rateLimitRetryAt ?? null;
  const setRateLimitWaiter = useSyncStore((state) => state.setRateLimitWaiter);

  // A read waiting on a rate limit keeps the app banner up through its retry, so the banner doesn't drop at the reset and come back if the retry is limited again.
  // A layout effect registers it before the error paints, so the pane never shows the rate limit reason for a frame before the banner takes it over.
  useLayoutEffect(() => {
    if (key === null || rateLimitRetryAt === null) {
      return;
    }
    const id = `${fetchName}:${key}`;
    setRateLimitWaiter(id, rateLimitRetryAt);
    return () => setRateLimitWaiter(id, null);
  }, [fetchName, key, rateLimitRetryAt, setRateLimitWaiter]);

  useEffect(() => {
    if (autoRetryAt === null) {
      return;
    }
    const timer = setTimeout(
      () => {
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

  // A read that hit the unreadable sign-in waits for the sync to come back to idle. The state is seen first, because the failed read can settle before the event that raises it.
  const waitingForSignIn = own?.waitingForSignIn ?? false;
  useEffect(() => {
    if (syncState === 'signInUnreadable') {
      sawSignInUnreadable.current = true;
    } else if (waitingForSignIn && sawSignInUnreadable.current && syncState === 'idle') {
      sawSignInUnreadable.current = false;
      refetch();
    } else if (!waitingForSignIn && syncState !== 'syncing') {
      sawSignInUnreadable.current = false;
    }
  }, [syncState, waitingForSignIn, refetch]);

  // Switching to a token is the way out of a restricted org, so the fetch runs again once it happens.
  useEffect(() => {
    const switched = lastAuthMethod.current !== authMethod;
    lastAuthMethod.current = authMethod;
    if (switched && error?.kind === 'restricted') {
      refetch();
    }
  }, [authMethod, error, refetch]);

  return { data, error, waitingForSignIn, loading: key !== null && data === null && error === null && !waitingForSignIn, autoRetryAt, retriesUsedUp, retry, retriedByReader: own?.byReader ?? false, refetchQuietly, quietEnded };
}

/** Only these failures count toward the budget. The rest have their own way out, or offer Open on GitHub. */
function budgetKind(error: FetchError): 'serverError' | 'rateLimited' | 'other' | null {
  return error.kind === 'serverError' || error.kind === 'rateLimited' || error.kind === 'other' ? error.kind : null;
}

function fromEntry(entry: BudgetEntry<FetchError>): Pick<Settled<unknown>, 'error' | 'autoRetryAt' | 'retriesUsedUp' | 'rateLimitRetryAt'> {
  const autoRetryAt = entry.automatic && entry.nextTryAt !== null ? new Date(entry.nextTryAt).toISOString() : null;
  return { error: entry.detail, autoRetryAt, retriesUsedUp: entry.usedUp, rateLimitRetryAt: entry.detail.kind === 'rateLimited' ? autoRetryAt : null };
}
