import type { UpdateKind } from '../../ipc/bindings/UpdateKind';

/**
 * What happened, in event wording. The parent Need attention list shows a row's categories ("Requested your review") beside its update
 * label, so no update label repeats a category label ("Assigned you").
 */
export const UPDATE_LABELS: Record<UpdateKind, string> = {
  opened: 'Opened',
  commented: 'Commented',
  reviewed: 'Reviewed',
  approved: 'Approved',
  'changes-requested': 'Requested changes',
  pushed: 'Pushed',
  merged: 'Merged',
  closed: 'Closed',
  reopened: 'Reopened',
  'review-requested': 'Review requested',
  assigned: 'Assigned to you',
  'workflow-failed': 'Workflow failed',
};

/** Not an update kind, because it stays true after the row is read. */
export const WORKFLOWS_NEED_APPROVAL = 'Workflows need approval';

/** The first label, then a count of the others: "Commented +2". */
export function updateSummary(labels: readonly string[]): string | null {
  if (labels.length === 0) {
    return null;
  }
  return labels.length === 1 ? labels[0] : `${labels[0]} +${labels.length - 1}`;
}
