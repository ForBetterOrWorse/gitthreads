import {
  AlertIcon,
  BellIcon,
  CheckIcon,
  CommentDiscussionIcon,
  DotFillIcon,
  GitCommitIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  IssueClosedIcon,
  IssueDraftIcon,
  IssueOpenedIcon,
  MailIcon,
  RocketIcon,
  ShieldIcon,
  SkipIcon,
  StopIcon,
  TagIcon,
  WorkflowIcon,
  XIcon,
  type Icon,
} from '@primer/octicons-react';
import type { CiRunOutcome } from '../../ipc/bindings/CiRunOutcome';
import type { SubjectState } from '../../ipc/bindings/SubjectState';
import type { SubjectType } from '../../ipc/bindings/SubjectType';
import type { Thread } from '../../ipc/bindings/Thread';
import type { ThreadCheckStatus } from '../../ipc/bindings/ThreadCheckStatus';
import styles from './list-row.module.css';

const SUBJECT_ICONS: Record<SubjectType, Icon> = {
  Issue: IssueOpenedIcon,
  PullRequest: GitPullRequestIcon,
  Discussion: CommentDiscussionIcon,
  Release: TagIcon,
  Commit: GitCommitIcon,
  CheckSuite: WorkflowIcon,
  // GitHub sends this type for a deployment waiting on review.
  WorkflowRun: RocketIcon,
  RepositoryVulnerabilityAlert: AlertIcon,
  RepositoryDependabotAlertsThread: AlertIcon,
  RepositoryAdvisory: ShieldIcon,
  RepositoryInvitation: MailIcon,
  Other: BellIcon,
};

type SubjectVisual = { icon: Icon; tone: 'muted' | 'open' | 'done' | 'closed' | 'success' | 'danger'; state: string | null };

/** The title of a CI notification says the outcome in words, so the icon adds no state to the row's name. */
const CI_OUTCOME_VISUALS: Record<CiRunOutcome, SubjectVisual> = {
  success: { icon: CheckIcon, tone: 'success', state: null },
  failure: { icon: XIcon, tone: 'danger', state: null },
  startupFailure: { icon: XIcon, tone: 'danger', state: null },
  cancelled: { icon: StopIcon, tone: 'muted', state: null },
  skipped: { icon: SkipIcon, tone: 'muted', state: null },
};

export const CHECK_VISUALS: Record<ThreadCheckStatus, { icon: Icon; tone: 'success' | 'danger' | 'attention'; label: string }> = {
  passing: { icon: CheckIcon, tone: 'success', label: 'Checks passing' },
  failing: { icon: XIcon, tone: 'danger', label: 'Checks failing' },
  running: { icon: DotFillIcon, tone: 'attention', label: 'Checks running' },
};

export function pullRequestVisual(state: SubjectState | null, isDraft: boolean): SubjectVisual {
  if (isDraft) {
    return { icon: GitPullRequestDraftIcon, tone: 'muted', state: 'Draft' };
  }
  if (state === 'open') {
    return { icon: GitPullRequestIcon, tone: 'open', state: null };
  }
  if (state === 'merged') {
    return { icon: GitMergeIcon, tone: 'done', state: 'Merged' };
  }
  if (state === 'closed') {
    return { icon: GitPullRequestClosedIcon, tone: 'closed', state: 'Closed' };
  }
  return { icon: GitPullRequestIcon, tone: 'muted', state: null };
}

/** Pull requests and issues use GitHub's state icons and colors: green for an open pull request or issue, gray with its own icon for a draft, purple for merged and completed, red for a closed pull request, gray for every other closed issue. A CI notification without a pull request shows its run's outcome. Everything else keeps its subject icon. */
export function subjectVisual(thread: Pick<Thread, 'subjectType' | 'subjectState' | 'isDraft' | 'closeReason' | 'ciOutcome'>): SubjectVisual {
  if (thread.subjectType === 'CheckSuite' && thread.ciOutcome !== null) {
    return CI_OUTCOME_VISUALS[thread.ciOutcome];
  }
  if (thread.subjectType === 'PullRequest') {
    return pullRequestVisual(thread.subjectState, thread.isDraft);
  }
  if (thread.subjectType === 'Issue' && thread.isDraft) {
    return { icon: IssueDraftIcon, tone: 'muted', state: 'Draft' };
  }
  if (thread.subjectType === 'Issue' && thread.subjectState === 'open') {
    return { icon: IssueOpenedIcon, tone: 'open', state: null };
  }
  if (thread.subjectType === 'Issue' && thread.subjectState === 'closed') {
    if (thread.closeReason === 'not-planned') {
      return { icon: SkipIcon, tone: 'muted', state: 'Closed as not planned' };
    }
    if (thread.closeReason === 'duplicate') {
      return { icon: SkipIcon, tone: 'muted', state: 'Closed as duplicate' };
    }
    if (thread.closeReason === 'completed') {
      return { icon: IssueClosedIcon, tone: 'done', state: 'Completed' };
    }
    // GitHub gave no reason, so the issue may not have been addressed: gray like not planned and duplicate.
    return { icon: IssueClosedIcon, tone: 'muted', state: 'Closed' };
  }
  return { icon: SUBJECT_ICONS[thread.subjectType], tone: 'muted', state: null };
}

/** A row's state icon in its tone, for use outside a list. Pass `label` when no text beside the icon says what it means. */
export function ToneIcon({ icon: Visual, tone, label }: { icon: Icon; tone: SubjectVisual['tone'] | 'attention'; label?: string }) {
  return <Visual className={styles.icon} data-tone={tone} aria-label={label} />;
}

/** The icon a thread's row shows, for use outside a list. */
export function SubjectIcon({ thread }: { thread: Thread }) {
  const { icon, tone } = subjectVisual(thread);
  return <ToneIcon icon={icon} tone={tone} />;
}
