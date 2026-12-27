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

/** The newest kind, then a count of the other kinds: "Commented +2". `updates` comes distinct and newest first. */
export function updateSummary(updates: readonly UpdateKind[]): string | null {
  if (updates.length === 0) {
    return null;
  }
  const newest = UPDATE_LABELS[updates[0]];
  return updates.length === 1 ? newest : `${newest} +${updates.length - 1}`;
}
