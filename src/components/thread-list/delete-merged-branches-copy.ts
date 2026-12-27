export const DELETE_MERGED_BRANCHES_LABEL = 'Delete merged branches';

/** The toolbar button's name while a run goes, such as "Delete merged branches, 25% done." The ring beside the label is not read. */
export function progressName(percent: number): string {
  return `${DELETE_MERGED_BRANCHES_LABEL}, ${percent}% done.`;
}

/** What takes the toolbar button's place after a run that deleted every branch, such as "3 branches deleted". */
export function deletedResult(count: number): string {
  return `${count} ${count === 1 ? 'branch' : 'branches'} deleted`;
}

export const CONFIRM_TITLE = 'Delete merged branches?';
export const CONFIRM_SCOPE_BEFORE = 'GitThreads deletes the branches of the merged pull requests in this list. Protected branches are ';
export const CONFIRM_SCOPE_EMPHASIS = 'excluded';
export const CONFIRM_RESTORE = 'You can restore a deleted branch from its pull request on GitHub.';
export const CONFIRM_CANCEL = 'Cancel';
export const CLOSE = 'Close';
export const CONFIRM_DELETE = DELETE_MERGED_BRANCHES_LABEL;

export const BRANCHES_TO_DELETE_LABEL = 'Branches to delete';
export const DELETED_LABEL = 'Deleted';
export const NOT_DELETED_LABEL = 'Not deleted';
export const REMAINING_LABEL = 'Remaining';
export const NOT_TRIED_LABEL = 'Not tried';

export const SUMMARY_HEADING = 'Summary';
export const DETAILS_HEADING = 'Details';

export const COLUMN_PULL_REQUEST = 'Pull request';
export const COLUMN_BRANCH = 'Branch';
export const COLUMN_REASON = 'Reason';
export const COLUMN_ACTIONS = 'Actions';
export const OPEN_ON_GITHUB = 'Open on GitHub';

/** A label with its count, such as "Deleted: 3". */
export function countLine(label: string, count: number): string {
  return `${label}: ${count}`;
}

/** The unavailable button's label while it counts down, such as "Delete merged branches (0:15)". */
export function countdownLabel(seconds: number): string {
  return `${CONFIRM_DELETE} (${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')})`;
}
