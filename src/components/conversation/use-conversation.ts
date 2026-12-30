import { useEffect, useRef, useState } from 'react';
import type { Conversation } from '../../ipc/bindings/Conversation';
import { type FetchError, useGithubFetch } from '../../hooks/use-github-fetch';
import { useRevisionWhileVisible } from '../../hooks/use-revision-while-visible';
import { fetchConversation, getCachedConversation } from '../../ipc/commands';
import { onReadProjectChangesChanged } from '../../ipc/events';

export type UseConversationResult = {
  conversation: Conversation | null;
  /** A conversation shows that GitHub has not confirmed: the saved copy, or the last fetched one after a failed refresh. */
  savedCopy: boolean;
  /** The read of this thread's saved copy has ended, whether it found one, found none, or failed. */
  savedSettled: boolean;
  /** The latest failure. It can sit beside a conversation, so the reader sees that the copy may be out of date. */
  error: FetchError | null;
  /** The load hit a saved sign-in the app can't read and waits for the next good sync. It is no error, since the app banner states the cause. */
  waitingForSignIn: boolean;
  /** True until the saved copy or GitHub answers, or the request fails. */
  loading: boolean;
  /** When a rate-limited load will be tried again on its own, as an ISO time. `null` once the reader has to retry. */
  autoRetryAt: string | null;
  /** The reader's tries are spent, so Try again is no longer offered. */
  retriesUsedUp: boolean;
  /** The reader's Try again. */
  retry: () => void;
  /** The last result came from `retry`. */
  retriedByReader: boolean;
  /**
   * An uploaded image failed to load, so its link may have expired: asks for the conversation again, showing nothing if
   * that fails. Returns whether a reload is running. After a failed one, it is `false` until the thread is reopened or a
   * fetch succeeds.
   */
  reloadExpiredImages: () => boolean;
  /** Goes up each time such a reload ends, in the same render as the conversation it brought. */
  imageReloadEnded: number;
};

/**
 * Loads a thread's conversation: the saved copy first, then the fetched one, which GitHub's answer replaces. Each fetch
 * names the copy the reader holds, so a stored copy that is current is not sent again. The fetch
 * rules (stale answers, reconnecting, rate limits) live in `useGithubFetch`. It fetches again when a sync moves the
 * thread's `updatedAt` while the thread is open, held while the window is hidden (`useRevisionWhileVisible`). It also fetches again when the Read project changes setting changes, since the conversation's project rows depend on it.
 */
export function useConversation(threadId: string | null, updatedAt: string | null): UseConversationResult {
  const [saved, setSaved] = useState<{ threadId: string; conversation: Conversation } | null>(null);
  const [savedReadFor, setSavedReadFor] = useState<string | null>(null);
  const visibleUpdatedAt = useRevisionWhileVisible(threadId, updatedAt);
  // Turning Read project changes on or off changes what a conversation holds, so each change counts as a new revision.
  const [projectSettingChanges, setProjectSettingChanges] = useState(0);
  useEffect(() => {
    const unlisten = onReadProjectChangesChanged(() => setProjectSettingChanges((count) => count + 1)).catch(() => null);
    return () => {
      void unlisten.then((stop) => stop?.());
    };
  }, []);
  const held = useRef<Conversation | null>(null);
  const fetched = useGithubFetch(
    threadId,
    // The only quiet fetch is the one for an image that failed to load.
    async (id, imageExpired = false) => {
      // `held` is the copy shown for the thread being fetched, so it is never another thread's. The answer resolves to the copy this call offered, even if a newer one shows by then.
      const offered = held.current;
      const answer = await fetchConversation(id, offered?.fetchedForUpdatedAt ?? null, imageExpired);
      if (answer.kind === 'full') {
        return answer.conversation;
      }
      if (offered === null) {
        throw new Error('The app answered "unchanged" to a fetch that held no copy.');
      }
      return offered;
    },
    { fetchName: 'conversation', revision: `${visibleUpdatedAt}:${projectSettingChanges}` }
  );

  useEffect(() => {
    if (threadId === null) {
      return;
    }
    let current = true;
    getCachedConversation(threadId)
      .catch(() => null)
      .then((cached) => {
        if (!current) {
          return;
        }
        if (cached) {
          setSaved({ threadId, conversation: cached });
        }
        setSavedReadFor(threadId);
      });
    return () => {
      current = false;
    };
  }, [threadId]);

  const savedOwn = saved !== null && saved.threadId === threadId ? saved.conversation : null;
  const conversation = fetched.data ?? savedOwn;
  held.current = conversation;
  const { error } = fetched;

  return {
    conversation,
    savedCopy: conversation !== null && (fetched.data === null || error !== null),
    savedSettled: threadId !== null && savedReadFor === threadId,
    error,
    waitingForSignIn: fetched.waitingForSignIn,
    loading: threadId !== null && conversation === null && error === null && !fetched.waitingForSignIn,
    autoRetryAt: fetched.autoRetryAt,
    retriesUsedUp: fetched.retriesUsedUp,
    retry: fetched.retry,
    retriedByReader: fetched.retriedByReader,
    reloadExpiredImages: fetched.refetchQuietly,
    imageReloadEnded: fetched.quietEnded,
  };
}
