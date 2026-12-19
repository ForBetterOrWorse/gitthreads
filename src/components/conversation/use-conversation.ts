import { useEffect, useRef, useState } from 'react';
import type { Conversation } from '../../ipc/bindings/Conversation';
import { type FetchError, useGithubFetch } from '../../hooks/use-github-fetch';
import { fetchConversation, getCachedConversation } from '../../ipc/commands';
import { onReadProjectChangesChanged } from '../../ipc/events';
import { useWindowVisibilityStore } from '../../store/window-visibility-store';

export type UseConversationResult = {
  conversation: Conversation | null;
  /** A conversation shows that GitHub has not confirmed: the saved copy, or the last fetched one after a failed refresh. */
  savedCopy: boolean;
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
};

/**
 * Loads a thread's conversation: the saved copy first, then the fetched one, which GitHub's answer replaces. Each fetch
 * names the copy the reader holds, so a stored copy that is current is not sent again. The fetch
 * rules (stale answers, reconnecting, rate limits) live in `useGithubFetch`. It fetches again when a sync moves the
 * thread's `updatedAt` while the thread is open, except while the window is hidden: then it holds the revision it last
 * fetched, and one fetch applies the newest when the window shows again. A thread's first fetch is never held. It also fetches again when the Read project changes setting changes, since the conversation's project rows depend on it.
 */
export function useConversation(threadId: string | null, updatedAt: string | null): UseConversationResult {
  const [saved, setSaved] = useState<{ threadId: string; conversation: Conversation } | null>(null);
  const hidden = useWindowVisibilityStore((state) => state.hidden);
  const applied = useRef({ threadId, revision: updatedAt });
  if (applied.current.threadId !== threadId || !hidden) {
    applied.current = { threadId, revision: updatedAt };
  }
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
    async (id) => {
      // `held` is the copy shown for the thread being fetched, so it is never another thread's. The answer resolves to the copy this call offered, even if a newer one shows by then.
      const offered = held.current;
      const answer = await fetchConversation(id, offered?.fetchedForUpdatedAt ?? null);
      if (answer.kind === 'full') {
        return answer.conversation;
      }
      if (offered === null) {
        throw new Error('The app answered "unchanged" to a fetch that held no copy.');
      }
      return offered;
    },
    { fetchName: 'conversation', revision: `${applied.current.revision}:${projectSettingChanges}` }
  );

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
  held.current = conversation;
  const { error } = fetched;

  return {
    conversation,
    savedCopy: conversation !== null && (fetched.data === null || error !== null),
    error,
    waitingForSignIn: fetched.waitingForSignIn,
    loading: threadId !== null && conversation === null && error === null && !fetched.waitingForSignIn,
    autoRetryAt: fetched.autoRetryAt,
    retriesUsedUp: fetched.retriesUsedUp,
    retry: fetched.retry,
    retriedByReader: fetched.retriedByReader,
  };
}
