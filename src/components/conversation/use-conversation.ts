import { useEffect, useState } from 'react';
import type { Conversation } from '../../ipc/bindings/Conversation';
import { type FetchError, useGithubFetch } from '../../hooks/use-github-fetch';
import { fetchConversation, getCachedConversation } from '../../ipc/commands';

export type UseConversationResult = {
  conversation: Conversation | null;
  /** A conversation shows that GitHub has not confirmed: the saved copy, or the last fetched one after a failed refresh. */
  savedCopy: boolean;
  /** The latest failure. It can sit beside a conversation, so the reader sees that the copy may be out of date. */
  error: FetchError | null;
  /** True until the saved copy or GitHub answers, or the request fails. */
  loading: boolean;
  /** When a rate-limited load will be tried again on its own, as an ISO time. `null` once the reader has to retry. */
  autoRetryAt: string | null;
  /** When Try again turns on, as an ISO time, or `null` when it works now. */
  retryAt: string | null;
  /** The reader's tries are spent, so Try again is no longer offered. */
  retriesUsedUp: boolean;
  /** The reader's Try again. */
  retry: () => void;
  /** The last result came from `retry`. */
  retriedByReader: boolean;
};

/**
 * Loads a thread's conversation: the saved copy first, then the fetched one, which GitHub's answer replaces. The fetch
 * rules (stale answers, reconnecting, rate limits) live in `useGithubFetch`. It fetches again when a sync moves the
 * thread's `updatedAt` while the thread is open.
 */
export function useConversation(threadId: string | null, updatedAt: string | null): UseConversationResult {
  const [saved, setSaved] = useState<{ threadId: string; conversation: Conversation } | null>(null);
  const fetched = useGithubFetch(threadId, fetchConversation, { fetchName: 'conversation', revision: updatedAt });

  useEffect(() => {
    if (threadId === null) {
      return;
    }
    let current = true;
    getCachedConversation(threadId)
      .catch(() => null)
      .then((cached) => {
        if (current && cached) {
          setSaved({ threadId, conversation: cached });
        }
      });
    return () => {
      current = false;
    };
  }, [threadId]);

  const savedOwn = saved !== null && saved.threadId === threadId ? saved.conversation : null;
  const conversation = fetched.data ?? savedOwn;
  const { error } = fetched;

  return {
    conversation,
    savedCopy: conversation !== null && (fetched.data === null || error !== null),
    error,
    loading: threadId !== null && conversation === null && error === null,
    autoRetryAt: fetched.autoRetryAt,
    retryAt: fetched.retryAt,
    retriesUsedUp: fetched.retriesUsedUp,
    retry: fetched.retry,
    retriedByReader: fetched.retriedByReader,
  };
}
