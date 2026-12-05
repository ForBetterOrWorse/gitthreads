import { useCallback, useEffect, useRef, useState } from 'react';
import type { ConversationError } from '../ipc/bindings/ConversationError';
import { isConversationError } from '../ipc/commands';
import { useInboxStore } from '../store/inbox-store';
import { useSessionStore } from '../store/session-store';
import { useSyncStore } from '../store/sync-store';
import { AUTOMATIC_RETRIES, type BudgetEntry, clearBudget, fetchStep, isWaiting, readBudget, recordFailure } from './retry-budget';

/** `gone` never reaches the UI as an error, because the hook reloads the inbox instead. `sessionEnded` never does either, because the app shows the sign-in screen. */
export type FetchError = Exclude<ConversationError, { kind: 'gone' | 'sessionEnded' }>;

/** How many automatic retries a read gets after a rate limit or a server error, before the reader's Try again takes over. */
export const MAX_AUTO_RETRIES = AUTOMATIC_RETRIES;

type Settled<T> = {
  key: string;
  data: T | null;
  error: FetchError | null;
  autoRetryAt: string | null;
  retryAt: string | null;
  retriesUsedUp: boolean;
  byReader: boolean;
};

export type UseGithubFetchResult<T> = {
  /** The latest result for the current key. It is `null` for a different key, so another key's data never shows. A failed refetch keeps the last data for the same key. */
  data: T | null;
  error: FetchError | null;
  /** True until the first result or failure for the current key. */
  loading: boolean;
  /** When a fetch that hit a rate limit or a server error will run again on its own, as an ISO time. `null` when it will not. */
  autoRetryAt: string | null;
  /** When Try again turns on, as an ISO time: after the next automatic retry, or after the wait that follows a failed try. `null` when it works now. */
  retryAt: string | null;
  /** The budget for this thread and fetch is spent, so Try again is no longer offered. */
  retriesUsedUp: boolean;
  /** A reader's Try again. It fetches now and clears the error while it runs. It does nothing while `retryAt` is in the future. */
  retry: () => void;
  /** The last result came from `retry`. */
  retriedByReader: boolean;
};

/**
 * Fetches `fetcher(key)` and applies the rules every GitHub read shares. A result for a key that is no longer
 * requested is dropped. `gone` reloads the inbox and `sessionEnded` waits for the sign-in screen, and neither is
 * an error. After `offline` it fetches again when the app is back online, and after `restricted` when the
 * sign-in method changes. Every other failure counts toward one budget per `fetchName` and key, which automatic
 * retries and the reader's Try again share and which survives switching keys (see `retry-budget.ts`). A change of `revision` fetches again. A rejection that is not a `ConversationError` is a bug and is rethrown.
 */
export function useGithubFetch<T>(key: string | null, fetcher: (key: string) => Promise<T>, options: { fetchName: string; revision?: unknown }): UseGithubFetchResult<T> {
  const { fetchName, revision } = options;
  const [settled, setSettled] = useState<Settled<T> | null>(null);
  const [attempt, setAttempt] = useState(0);
  const offline = useSyncStore((state) => state.syncStatus?.state === 'offline');
  const wasOffline = useRef(offline);
  const authMethod = useSessionStore((state) => state.session?.authMethod ?? null);
  const lastAuthMethod = useRef(authMethod);
  const lastAttempt = useRef(0);
  const readerAttempt = useRef<{ key: string | null; revision: unknown; attempt: number } | null>(null);
  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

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
          setSettled({ key: id, data, error: null, autoRetryAt: null, retryAt: null, retriesUsedUp: false, byReader });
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
        const counted = budgetKind(reason);
        const now = Date.now();
        const tracking =
          counted === null
            ? { autoRetryAt: null, retryAt: null, retriesUsedUp: false }
            : fromEntry(recordFailure(fetchName, id, (failures) => fetchStep(counted, failures, reason.kind === 'rateLimited' ? Date.parse(reason.resumeAt) : null, now), reason, now));
        setSettled((previous) => ({ data: previous?.key === id ? previous.data : null, key: id, error: reason, ...tracking, byReader }));
      }
    );
    return () => {
      stale = true;
    };
  }, [key, fetchName, revision, attempt]);

  const refetch = useCallback(() => {
    setSettled((previous) => (previous ? { ...previous, error: null, autoRetryAt: null, retryAt: null } : previous));
    setAttempt((value) => value + 1);
  }, []);

  const retry = useCallback(() => {
    if (key === null || isWaiting(readBudget(fetchName, key, Date.now()), Date.now())) {
      return;
    }
    readerAttempt.current = { key, revision, attempt: attempt + 1 };
    refetch();
  }, [key, fetchName, revision, attempt, refetch]);

  const own = settled !== null && settled.key === key ? settled : null;
  const data = own?.data ?? null;
  const error = own?.error ?? null;
  const autoRetryAt = error ? (own?.autoRetryAt ?? null) : null;
  const settledRetryAt = error ? (own?.retryAt ?? null) : null;
  const retryAt = settledRetryAt !== null && Date.parse(settledRetryAt) > Date.now() ? settledRetryAt : null;
  const [, setClock] = useState(0);

  // `retryAt` turns `null` once its time passes, so the hook renders again then.
  useEffect(() => {
    if (retryAt === null) {
      return;
    }
    const timer = setTimeout(() => setClock((value) => value + 1), Math.max(0, Date.parse(retryAt) - Date.now()));
    return () => clearTimeout(timer);
  }, [retryAt]);
  const retriesUsedUp = error !== null && (own?.retriesUsedUp ?? false);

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

  // Switching to a token is the way out of a restricted org, so the fetch runs again once it happens.
  useEffect(() => {
    const switched = lastAuthMethod.current !== authMethod;
    lastAuthMethod.current = authMethod;
    if (switched && error?.kind === 'restricted') {
      refetch();
    }
  }, [authMethod, error, refetch]);

  return { data, error, loading: key !== null && data === null && error === null, autoRetryAt, retryAt, retriesUsedUp, retry, retriedByReader: own?.byReader ?? false };
}

/** Only these failures count toward the budget. The rest have their own way out, or offer Open on GitHub. */
function budgetKind(error: FetchError): 'serverError' | 'rateLimited' | 'other' | null {
  return error.kind === 'serverError' || error.kind === 'rateLimited' || error.kind === 'other' ? error.kind : null;
}

function fromEntry(entry: BudgetEntry<FetchError>): Pick<Settled<unknown>, 'error' | 'autoRetryAt' | 'retryAt' | 'retriesUsedUp'> {
  const at = entry.nextTryAt === null ? null : new Date(entry.nextTryAt).toISOString();
  return { error: entry.detail, autoRetryAt: entry.automatic ? at : null, retryAt: at, retriesUsedUp: entry.usedUp };
}
