import { useCallback, useEffect, useRef, useState } from 'react';
import type { Conversation } from '../../ipc/bindings/Conversation';
import type { ConversationError } from '../../ipc/bindings/ConversationError';
import { fetchConversation, getCachedConversation, isConversationError } from '../../ipc/commands';
import { useInboxStore } from '../../store/inbox-store';
import { useSessionStore } from '../../store/session-store';
import { useSyncStore } from '../../store/sync-store';

/** `gone` never reaches the UI as an error, because the hook reloads the inbox instead. `sessionEnded` never does either, because the app shows the sign-in screen. */
export type LoadError = Exclude<ConversationError, { kind: 'gone' | 'sessionEnded' }>;

/** Automatic retries after a rate limit, per opened thread. After the last one, the reader retries. */
export const MAX_AUTO_RETRIES = 3;
/** Each automatic retry waits for GitHub's time and at least this long, doubled per retry (1, 2, then 4 minutes), so a missing or early time from GitHub never causes fast repeats. */
export const AUTO_RETRY_FLOOR_MS = 60_000;

type Loaded = { threadId: string; conversation: Conversation | null; error: LoadError | null; autoRetryAt: string | null };

export type UseConversationResult = {
  conversation: Conversation | null;
  /** Set only while there is nothing to show. A failed revalidation keeps the cached conversation. */
  error: LoadError | null;
  /** True until the cache or GitHub answers, or the request fails. */
  loading: boolean;
  /** When a rate-limited load will be tried again on its own, as an ISO time. `null` once the reader has to retry. */
  autoRetryAt: string | null;
  /** Loads again now. It ends automatic retries for this thread. */
  retry: () => void;
  /** Cancels the scheduled automatic retry. The reader retries from then on. */
  stopAutoRetry: () => void;
};

function toConversationError(reason: unknown): ConversationError {
  return isConversationError(reason) ? reason : { kind: 'other', message: reason instanceof Error ? reason.message : String(reason) };
}

/**
 * Loads a thread's conversation: the cached copy first, then the revalidated one. Answers for a thread that is
 * no longer requested are dropped. Revalidates when a sync moves the thread's `updatedAt` while it is open, and
 * refetches when the app comes back online after an offline failure. After a rate limit it retries on its own up
 * to `MAX_AUTO_RETRIES` times per opened thread, unless the reader stops it or retries by hand.
 */
export function useConversation(threadId: string | null, updatedAt: string | null): UseConversationResult {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [attempt, setAttempt] = useState(0);
  const offline = useSyncStore((state) => state.syncStatus?.state === 'offline');
  const wasOffline = useRef(offline);
  const authMethod = useSessionStore((state) => state.session?.authMethod ?? null);
  const lastAuthMethod = useRef(authMethod);
  const autoThreadId = useRef<string | null>(null);
  const autoRetries = useRef(0);
  const autoStopped = useRef(false);

  useEffect(() => {
    if (threadId === null) {
      return;
    }
    let current = true;
    const id = threadId;
    if (autoThreadId.current !== id) {
      autoThreadId.current = id;
      autoRetries.current = 0;
      autoStopped.current = false;
    }
    function update(change: Partial<Pick<Loaded, 'conversation' | 'error' | 'autoRetryAt'>>) {
      if (current) {
        setLoaded((previous) => ({ threadId: id, conversation: null, error: null, autoRetryAt: null, ...(previous?.threadId === id ? previous : {}), ...change }));
      }
    }
    async function load() {
      const cached = await getCachedConversation(id).catch(() => null);
      if (!current) {
        return;
      }
      if (cached) {
        update({ conversation: cached });
      }
      try {
        const fresh = await fetchConversation(id);
        update({ conversation: fresh, error: null, autoRetryAt: null });
      } catch (reason: unknown) {
        const failure = toConversationError(reason);
        if (failure.kind === 'gone') {
          // The thread left the local data before the inbox update reached the webview, so reload the inbox, which drops the thread and its pane.
          useInboxStore
            .getState()
            .load()
            .catch(() => undefined);
          return;
        }
        if (failure.kind === 'sessionEnded') {
          // The session is already `tokenInvalid` or signed out, so the sign-in screen replaces the app.
          return;
        }
        update({ error: failure, autoRetryAt: failure.kind === 'rateLimited' ? nextAutoRetryAt(failure.resumeAt) : null });
      }
    }
    void load();
    function nextAutoRetryAt(resumeAt: string): string | null {
      if (autoStopped.current || autoRetries.current >= MAX_AUTO_RETRIES) {
        return null;
      }
      const floor = Date.now() + AUTO_RETRY_FLOOR_MS * 2 ** autoRetries.current;
      return new Date(Math.max(Date.parse(resumeAt), floor)).toISOString();
    }
    return () => {
      current = false;
    };
  }, [threadId, updatedAt, attempt]);

  const reload = useCallback(() => {
    setLoaded((previous) => (previous ? { ...previous, error: null, autoRetryAt: null } : previous));
    setAttempt((value) => value + 1);
  }, []);

  const retry = useCallback(() => {
    autoStopped.current = true;
    reload();
  }, [reload]);

  const stopAutoRetry = useCallback(() => {
    autoStopped.current = true;
    setLoaded((previous) => (previous ? { ...previous, autoRetryAt: null } : previous));
  }, []);

  const own = loaded !== null && loaded.threadId === threadId ? loaded : null;
  const conversation = own?.conversation ?? null;
  const error = conversation ? null : (own?.error ?? null);
  const autoRetryAt = error ? (own?.autoRetryAt ?? null) : null;

  useEffect(() => {
    if (autoRetryAt === null) {
      return;
    }
    const timer = setTimeout(
      () => {
        autoRetries.current += 1;
        reload();
      },
      Math.max(0, Date.parse(autoRetryAt) - Date.now())
    );
    return () => clearTimeout(timer);
  }, [autoRetryAt, reload]);

  useEffect(() => {
    const cameBackOnline = wasOffline.current && !offline;
    wasOffline.current = offline;
    if (cameBackOnline && error?.kind === 'offline') {
      reload();
    }
  }, [offline, error, reload]);

  // Switching to a token is the way out of a restricted org, so the conversation loads again once it happens.
  useEffect(() => {
    const switched = lastAuthMethod.current !== authMethod;
    lastAuthMethod.current = authMethod;
    if (switched && error?.kind === 'restricted') {
      reload();
    }
  }, [authMethod, error, reload]);

  return { conversation, error, loading: threadId !== null && conversation === null && error === null, autoRetryAt, retry, stopAutoRetry };
}
