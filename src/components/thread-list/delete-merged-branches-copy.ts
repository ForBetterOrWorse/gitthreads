export const DELETE_MERGED_BRANCHES_LABEL = 'Delete merged branches';

export const CONFIRM_TITLE = 'Delete merged branches?';
export const CONFIRM_SCOPE_BEFORE = 'GitThreads deletes the branches of the merged pull requests in this list. Protected branches are ';
export const CONFIRM_SCOPE_EMPHASIS = 'excluded';
export const CONFIRM_RESTORE = 'You can restore a deleted branch from its pull request on GitHub.';
export const CONFIRM_CANCEL = 'Cancel';
export const CONFIRM_DELETE = DELETE_MERGED_BRANCHES_LABEL;

export const NOT_DELETED_LABEL = 'Not deleted';
export const OPEN_ON_GITHUB = 'Open on GitHub';

/** Names the pull request so each Open on GitHub link in the list is distinguishable, and keeps the visible label inside the name. */
export function openOnGithubName(title: string): string {
  return `${OPEN_ON_GITHUB}: ${title}`;
}
