import { homeOf } from '../../inbox/home-of';
import type { Thread } from '../../ipc/bindings/Thread';
import { selectRunReopenable, useDeleteMergedBranchesStore } from '../../store/delete-merged-branches-store';

/** The Your PRs threads in the list whose branch can be deleted. The list is already narrowed by the search and filters, so the action covers only what the user sees. */
export function deletableYourPrs(threads: Thread[]): Thread[] {
  return threads.filter((thread) => !thread.isDone && thread.branchDeletable && homeOf(thread) === 'your-prs');
}

export type DeleteMergedBranches = {
  /** Branches the next confirmation would delete. */
  count: number;
  /** The button shows: something is deletable, or a run goes or stopped with pull requests not tried. */
  visible: boolean;
  open: () => void;
};

/** The toolbar button's view of the Delete merged branches run, which lives in its own store so it outlasts the view. `deletable` is empty outside Your PRs. */
export function useDeleteMergedBranches(deletable: Thread[], inYourPrs: boolean): DeleteMergedBranches {
  const reopenable = useDeleteMergedBranchesStore(selectRunReopenable);
  const openDialog = useDeleteMergedBranchesStore((state) => state.openDialog);
  return { count: deletable.length, visible: inYourPrs && (deletable.length > 0 || reopenable), open: () => openDialog(deletable) };
}
