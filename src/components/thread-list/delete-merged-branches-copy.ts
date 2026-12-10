export const DELETE_MERGED_BRANCHES_LABEL = 'Delete merged branches';

export function confirmTitle(count: number): string {
  return count === 1 ? 'Delete the branch of 1 merged pull request?' : `Delete the branches of ${count} merged pull requests?`;
}

export const CONFIRM_BODY = "GitThreads deletes each pull request's branch on GitHub. It skips a branch that has new commits after the merge, and the repository's default branch. You can restore a deleted branch from its pull request on GitHub.";
export const CONFIRM_CANCEL = 'Cancel';
export const CONFIRM_DELETE = 'Delete branches';

export const NOT_DELETED_LABEL = 'Not deleted';
export const OPEN_ON_GITHUB = 'Open on GitHub';

/** Names the pull request so each Open on GitHub link in the list is distinguishable, and keeps the visible label inside the name. */
export function openOnGithubName(title: string): string {
  return `${OPEN_ON_GITHUB}: ${title}`;
}
