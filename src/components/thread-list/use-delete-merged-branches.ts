import { useGithubUnavailableReason } from '../../hooks/use-rate-limit-hold';
import { homeOf } from '../../inbox/home-of';
import type { Thread } from '../../ipc/bindings/Thread';
import { runCounts, selectProgressPercent, selectRunReopenable, useDeleteMergedBranchesStore } from '../../store/delete-merged-branches-store';

/** The Your PRs threads in the list whose branch can be deleted. The list is already narrowed by the search and filters, so the action covers only what the user sees. */
export function deletableYourPrs(threads: Thread[]): Thread[] {
  return threads.filter((thread) => !thread.isDone && thread.branchDeletable && homeOf(thread) === 'your-prs');
}

export type DeleteMergedBranches = {
  /** Branches the next confirmation would delete. */
  count: number;
  /** The button shows: something is deletable, or a run goes or stopped with pull requests not tried. */
  visible: boolean;
  /** How much of the run is done, from 0 to 100, while it goes. `null` otherwise. */
  progress: number | null;
  /** Why a new run can't start now (offline or a rate limit), or `null`. A run that goes or stopped with pull requests not tried can always be reopened. */
  unavailableReason: string | null;
  open: () => void;
  /** The result that takes the button's place after a run that deleted every branch, until another branch can be deleted. `null` otherwise. */
  result: { deleted: number; takesFocus: boolean } | null;
};

/** The toolbar button's view of the Delete merged branches run, which lives in its own store so it outlasts the view. `deletable` is empty outside Your PRs. */
export function useDeleteMergedBranches(deletable: Thread[], inYourPrs: boolean): DeleteMergedBranches {
  const reopenable = useDeleteMergedBranchesStore(selectRunReopenable);
  const running = useDeleteMergedBranchesStore((state) => state.running);
  const percent = useDeleteMergedBranchesStore(selectProgressPercent);
  const githubUnavailableReason = useGithubUnavailableReason();
  const openDialog = useDeleteMergedBranchesStore((state) => state.openDialog);
  const run = useDeleteMergedBranchesStore((state) => (state.endNotice?.end === 'allDeleted' ? state.run : null));
  const buttonFocused = useDeleteMergedBranchesStore((state) => state.endNotice?.buttonFocused ?? false);
  // The list reloads a moment after the run ends, so until then it still marks the deleted branches as deletable.
  const remaining = run === null ? deletable : deletable.filter((thread) => !run.threadIds.includes(thread.id));
  return {
    count: remaining.length,
    visible: inYourPrs && (remaining.length > 0 || reopenable),
    progress: running ? percent : null,
    unavailableReason: running || reopenable ? null : githubUnavailableReason,
    open: () => openDialog(remaining),
    result: inYourPrs && run !== null && remaining.length === 0 ? { deleted: runCounts(run).deleted, takesFocus: buttonFocused } : null,
  };
}
