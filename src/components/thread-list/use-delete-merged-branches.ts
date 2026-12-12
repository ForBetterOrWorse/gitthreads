import { useEffect, useRef, useState } from 'react';
import { useIsBefore } from '../../hooks/use-is-before';
import { homeOf } from '../../inbox/home-of';
import type { ConversationError } from '../../ipc/bindings/ConversationError';
import type { Thread } from '../../ipc/bindings/Thread';
import { deleteMergedBranches } from '../../ipc/commands';
import { useSyncStore } from '../../store/sync-store';
import { describeBranchRefusal, describeDeleteMergedBranchesStop } from '../feedback/github-errors';

/** The Your PRs threads in the list whose branch can be deleted. The list is already narrowed by the search and filters, so the action covers only what the user sees. */
export function deletableYourPrs(threads: Thread[]): Thread[] {
  return threads.filter((thread) => !thread.isDone && thread.branchDeletable && homeOf(thread) === 'your-prs');
}

export type NotDeleted = { threadId: string; title: string; reason: string };

export type DeleteMergedBranchesResult = {
  deleted: number;
  alreadyGone: number;
  notDeleted: NotDeleted[];
  /** Why the run stopped, or `null` when it went through every pull request or the app answers the stop elsewhere. */
  stopMessage: string | null;
  stopped: ConversationError | null;
};

export type DeleteMergedBranches = {
  count: number;
  /** Pull requests the confirmation asks about, or `null` while it is closed. */
  confirming: Thread[] | null;
  running: boolean;
  /** The button can't work yet: the app is offline after an offline stop, or the rate limit hasn't reset. */
  blocked: boolean;
  result: DeleteMergedBranchesResult | null;
  openConfirm: () => void;
  closeConfirm: () => void;
  confirm: () => void;
};

/**
 * The Delete merged branches action. `inView` is whether the Your PRs view is showing: the result stays until the next run or until the user leaves the view.
 */
export function useDeleteMergedBranches(deletable: Thread[], inView: boolean): DeleteMergedBranches {
  const [confirming, setConfirming] = useState<Thread[] | null>(null);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<DeleteMergedBranchesResult | null>(null);
  const [wasInView, setWasInView] = useState(inView);
  const inViewRef = useRef(inView);
  const runningRef = useRef(false);

  useEffect(() => {
    inViewRef.current = inView;
  }, [inView]);

  if (inView !== wasInView) {
    setWasInView(inView);
    if (!inView) {
      setResult(null);
      setConfirming(null);
    }
  }

  const stopped = result?.stopped ?? null;
  const stillOffline = useSyncStore((state) => state.syncStatus?.state === 'offline');
  const resumeAt = stopped?.kind === 'rateLimited' ? Date.parse(stopped.resumeAt) : null;
  const beforeReset = useIsBefore(resumeAt);
  const blocked = (stopped?.kind === 'offline' && stillOffline) || beforeReset;

  function openConfirm() {
    if (blocked || running) {
      return;
    }
    setConfirming(deletable);
  }

  function confirm() {
    if (confirming === null || runningRef.current) {
      return;
    }
    const threads = confirming;
    runningRef.current = true;
    setConfirming(null);
    setRunning(true);
    deleteMergedBranches(threads.map((thread) => thread.id))
      .then((summary) => {
        if (!inViewRef.current) {
          return;
        }
        const titles = new Map(threads.map((thread) => [thread.id, thread.title]));
        const titleOf = (threadId: string) => {
          const title = titles.get(threadId);
          if (title === undefined) {
            throw new Error('A refused pull request is always one the run was given.');
          }
          return title;
        };
        setResult({
          deleted: summary.deleted.length,
          alreadyGone: summary.alreadyGone.length,
          notDeleted: summary.refused.map(({ threadId, reason }) => ({ threadId, title: titleOf(threadId), reason: describeBranchRefusal(reason) })),
          stopMessage: summary.stopped === null ? null : describeDeleteMergedBranchesStop(summary.stopped),
          stopped: summary.stopped,
        });
      })
      .finally(() => {
        runningRef.current = false;
        setRunning(false);
      });
  }

  return { count: deletable.length, confirming, running, blocked, result, openConfirm, closeConfirm: () => setConfirming(null), confirm };
}
