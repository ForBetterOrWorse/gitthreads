import {
  AlertIcon,
  BellIcon,
  CheckIcon,
  ClockIcon,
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
import { Avatar, Label } from '@primer/react';
import { memo, type KeyboardEvent } from 'react';
import { ATTENTION_LABELS, ATTENTION_ORDER } from '../../inbox/build-nav-tree';
import { shownCheckStatus } from '../../inbox/check-status';
import { reminderState } from '../../inbox/reminder-state';
import { isItemUnread, type ListItem } from '../../inbox/select-items';
import type { CiRunOutcome } from '../../ipc/bindings/CiRunOutcome';
import type { SubjectType } from '../../ipc/bindings/SubjectType';
import type { Thread } from '../../ipc/bindings/Thread';
import type { ThreadCheckStatus } from '../../ipc/bindings/ThreadCheckStatus';
import type { TriageKind } from '../../store/inbox-store';
import { AUTHOR_TAG_LABELS, AuthorTag } from '../author-tag';
import { sizedAvatarUrl } from '../sized-avatar-url';
import { ListRow, type RowLayout } from './list-row';
import { formatRelative, ROW_HEIGHT, rowHeight } from './list-metrics';
import { reminderText } from './reminder-text';
import { RowActions } from './row-actions';
import { UPDATE_LABELS, updateSummary } from './update-labels';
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

const CHECK_VISUALS: Record<ThreadCheckStatus, { icon: Icon; tone: 'success' | 'danger' | 'attention'; label: string }> = {
  passing: { icon: CheckIcon, tone: 'success', label: 'Checks passing' },
  failing: { icon: XIcon, tone: 'danger', label: 'Checks failing' },
  running: { icon: DotFillIcon, tone: 'attention', label: 'Checks running' },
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

/** Pull requests and issues use GitHub's state icons and colors: green for an open pull request or issue, gray with its own icon for a draft, purple for merged and completed, red for a closed pull request, gray for every other closed issue. A CI notification without a pull request shows its run's outcome. Everything else keeps its subject icon. */
function subjectVisual(thread: Thread): SubjectVisual {
  if (thread.subjectType === 'CheckSuite' && thread.ciOutcome !== null) {
    return CI_OUTCOME_VISUALS[thread.ciOutcome];
  }
  if (thread.subjectType === 'PullRequest' && thread.isDraft) {
    return { icon: GitPullRequestDraftIcon, tone: 'muted', state: 'Draft' };
  }
  if (thread.subjectType === 'Issue' && thread.isDraft) {
    return { icon: IssueDraftIcon, tone: 'muted', state: 'Draft' };
  }
  if (thread.subjectType === 'PullRequest' && thread.subjectState === 'open') {
    return { icon: GitPullRequestIcon, tone: 'open', state: null };
  }
  if (thread.subjectType === 'Issue' && thread.subjectState === 'open') {
    return { icon: IssueOpenedIcon, tone: 'open', state: null };
  }
  if (thread.subjectType === 'PullRequest' && thread.subjectState === 'merged') {
    return { icon: GitMergeIcon, tone: 'done', state: 'Merged' };
  }
  if (thread.subjectType === 'PullRequest' && thread.subjectState === 'closed') {
    return { icon: GitPullRequestClosedIcon, tone: 'closed', state: 'Closed' };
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

/** A team of the repository's own org shows by its slug, since the repository name beside it gives the org. Past the first team, the label counts the rest. */
export function teamLabel(teams: readonly string[], orgLogin: string): string | null {
  if (teams.length === 0) {
    return null;
  }
  const [org, slug] = teams[0].split('/');
  const first = org.toLowerCase() === orgLogin.toLowerCase() ? slug : teams[0];
  return teams.length === 1 ? first : `${first} +${teams.length - 1}`;
}

type ThreadRowProps = {
  item: ListItem;
  /** Zero-based position, exposed as `aria-rowindex`. */
  index: number;
  /** Vertical position in pixels, applied through the `--row-offset` custom property. */
  offset: number;
  showRepoName: boolean;
  /** Names the categories: an attention item's own, or every category a thread item's thread has. The parent Need attention view lists items of many categories, and the label says why each is there. */
  showCategory?: boolean;
  /** A team list names the teams each item mentions or requests. */
  showTeams?: boolean;
  /** Set in the Reminders list only, to local midnight today. The row then says its reminder's state, which decides its dot and emphasis in place of its read state. */
  reminderDay?: number;
  open: boolean;
  /** The one row (and its controls) in the tab order. */
  tabbable: boolean;
  selected: boolean;
  /** `range` is true when Shift was held for the click. */
  onToggleSelect: (key: string, range: boolean) => void;
  registerRow: (key: string, element: HTMLElement | null) => void;
  onOpen: (key: string) => void;
  /** Row-level key handling (`j`/`k`, arrows, `Enter`) lives in `ThreadList`. */
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onFocusRow: (key: string) => void;
  /** Why GitHub is unavailable (offline or a rate limit), or `null`. The actions that need GitHub follow it. */
  unavailableReason: string | null;
  onAction: (kind: TriageKind, key: string) => void;
  /** Rows slide to a new offset instead of jumping while the list changes. */
  sliding?: boolean;
  /** The row was inserted by a sync and fades in. */
  entering?: boolean;
  /** A decorative copy of a row that just left the view, kept briefly so it can fade out. */
  exiting?: boolean;
};

/** Memoized, because moving focus renders the list and each row holds several buttons and a menu. */
export const ThreadRow = memo(function ThreadRow({
  item,
  index,
  offset,
  showRepoName,
  showCategory = false,
  showTeams = false,
  reminderDay,
  open,
  tabbable,
  selected,
  onToggleSelect,
  registerRow,
  onOpen,
  onKeyDown,
  onFocusRow,
  unavailableReason,
  onAction,
  sliding = false,
  entering = false,
  exiting = false,
}: ThreadRowProps) {
  const { thread, attention } = item;
  const unread = isItemUnread(item);
  const time = attention ? attention.latestEventAt : thread.activityAt;
  const categories = showCategory ? (attention ? [attention.category] : ATTENTION_ORDER.filter((category) => thread.attention.some((candidate) => candidate.category === category))).map((category) => ATTENTION_LABELS[category]) : [];
  const team = showTeams && attention ? teamLabel(attention.teams, thread.orgLogin) : null;
  const badges = team === null ? categories : [...categories, team];
  const { icon: SubjectIcon, tone, state } = subjectVisual(thread);
  // An attention item has its own read state, so a read item shows no updates even while the thread has some.
  const updates = unread ? thread.updates : [];
  const updateNames = updates.map((kind) => UPDATE_LABELS[kind]);
  const { authorLogin, authorAssociation } = thread;
  const reminder = reminderDay === undefined || thread.reminder === null ? null : { state: reminderState(thread.reminder), text: reminderText(thread.reminder, reminderDay) };
  // A bare time would sound like the row's activity time, so an upcoming one is named as a reminder.
  const stateName = reminder === null ? (unread ? 'Unread' : null) : reminder.state === 'upcoming' ? `Reminder: ${reminder.text}` : reminder.text;
  // As GitHub's lists write it. The stored login is the bare name.
  const authorName = authorLogin !== null && thread.openedByBot ? `${authorLogin}[bot]` : authorLogin;
  const status = authorLogin === null ? null : shownCheckStatus(thread);
  const check = status === null ? null : CHECK_VISUALS[status];
  // Without the repository line the author line is line 2, and its tag is pill-height.
  const layout: RowLayout = showRepoName ? (badges.length === 0 ? 'meta' : 'labeledMeta') : authorLogin !== null ? 'labeledMeta' : updateNames.length === 0 ? 'title' : 'updateLine';
  const label = [
    stateName,
    state,
    thread.number === null ? thread.title : `${thread.title} #${thread.number}`,
    ...categories,
    team === null ? null : attention?.teams.join(', '),
    thread.repoFullName,
    authorName === null ? null : `Opened by ${authorName}`,
    authorLogin === null || authorAssociation === null ? null : AUTHOR_TAG_LABELS[authorAssociation],
    check?.label,
    formatRelative(time),
    ...updateNames,
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <ListRow
      id={item.key}
      index={index}
      offset={offset}
      label={label}
      title={thread.title}
      unread={reminder === null && unread}
      due={reminder?.state === 'due'}
      time={time}
      update={updateSummary(updates)}
      layout={layout}
      tall={rowHeight(thread, showRepoName) > ROW_HEIGHT}
      open={open}
      tabbable={tabbable}
      selected={selected}
      icon={<SubjectIcon className={styles.icon} data-tone={tone} />}
      actions={<RowActions thread={thread} attention={attention} unavailableReason={unavailableReason} onAction={onAction} />}
      onToggleSelect={onToggleSelect}
      registerRow={registerRow}
      onOpen={onOpen}
      onKeyDown={onKeyDown}
      onFocusRow={onFocusRow}
      sliding={sliding}
      entering={entering}
      exiting={exiting}
    >
      <div className={styles.titleLine}>
        <div title={thread.title} className={styles.title}>
          {thread.title}
        </div>
        {thread.number === null ? null : <span className={styles.number}>{`#${thread.number}`}</span>}
      </div>
      {showRepoName ? (
        <div className={reminder === null ? styles.meta : `${styles.meta} ${styles.reminderLine}`}>
          <span className={styles.repo}>{thread.repoFullName}</span>
          {reminder === null ? null : (
            <span className={styles.reminder}>
              <ClockIcon size={12} />
              {reminder.text}
            </span>
          )}
          {badges.map((badge) => (
            <Label key={badge} variant="secondary">
              {badge}
            </Label>
          ))}
        </div>
      ) : null}
      {authorLogin === null ? null : (
        <div className={styles.author}>
          <span className={styles.identity}>
            {thread.authorAvatarUrl === null ? null : <Avatar loading="lazy" src={sizedAvatarUrl(thread.authorAvatarUrl)} size={14} alt="" />}
            <span className={styles.login}>{authorName}</span>
          </span>
          <AuthorTag association={authorAssociation} />
          {check === null ? null : <check.icon className={styles.icon} data-tone={check.tone} />}
        </div>
      )}
    </ListRow>
  );
});
