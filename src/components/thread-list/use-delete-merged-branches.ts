import { useGithubUnavailableReason } from '../../hooks/use-rate-limit-hold';
import { homeOf } from '../../inbox/home-of';
import type { Thread } from '../../ipc/bindings/Thread';
import { selectProgressPercent, selectRunReopenable, useDeleteMergedBranchesStore } from '../../store/delete-merged-branches-store';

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
};

/** The toolbar button's view of the Delete merged branches run, which lives in its own store so it outlasts the view. `deletable` is empty outside Your PRs. */
export function useDeleteMergedBranches(deletable: Thread[], inYourPrs: boolean): DeleteMergedBranches {
  const reopenable = useDeleteMergedBranchesStore(selectRunReopenable);
  const running = useDeleteMergedBranchesStore((state) => state.running);
  const percent = useDeleteMergedBranchesStore(selectProgressPercent);
  const githubUnavailableReason = useGithubUnavailableReason();
  const openDialog = useDeleteMergedBranchesStore((state) => state.openDialog);
  return { count: deletable.length, visible: inYourPrs && (deletable.length > 0 || reopenable), progress: running ? percent : null, unavailableReason: running || reopenable ? null : githubUnavailableReason, open: () => openDialog(deletable) };
}
