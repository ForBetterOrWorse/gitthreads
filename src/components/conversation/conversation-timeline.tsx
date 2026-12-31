import {
  ArrowRightIcon,
  BlockedIcon,
  CheckCircleFillIcon,
  CheckIcon,
  CircleSlashIcon,
  CommentDiscussionIcon,
  CommentIcon,
  DiffAddedIcon,
  DotFillIcon,
  DuplicateIcon,
  EyeIcon,
  CrossReferenceIcon,
  FileDiffIcon,
  GitBranchIcon,
  GitCommitIcon,
  MarkGithubIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  IssueClosedIcon,
  IssueOpenedIcon,
  IssueReopenedIcon,
  IssueTrackedByIcon,
  IssueTracksIcon,
  KeyIcon,
  ListUnorderedIcon,
  LockIcon,
  MilestoneIcon,
  PencilIcon,
  PersonIcon,
  PinIcon,
  RocketIcon,
  RepoPushIcon,
  SkipIcon,
  StackIcon,
  TableIcon,
  TagIcon,
  TrashIcon,
  XCircleFillIcon,
} from '@primer/octicons-react';
import { Avatar, BranchName, Label, RelativeTime, Stack, Timeline, VisuallyHidden } from '@primer/react';
import '@primer/css/dist/markdown.css';
import { Fragment, type ReactNode, memo, useEffect, useMemo, useRef, useState } from 'react';
import { useSessionStore } from '../../store/session-store';
import type { AttentionEventRef } from '../../ipc/bindings/AttentionEventRef';
import type { CloseReason } from '../../ipc/bindings/CloseReason';
import type { Closer } from '../../ipc/bindings/Closer';
import type { BlockDuration } from '../../ipc/bindings/BlockDuration';
import type { Conversation } from '../../ipc/bindings/Conversation';
import type { CheckRollupState } from '../../ipc/bindings/CheckRollupState';
import type { ConversationCommit } from '../../ipc/bindings/ConversationCommit';
import type { ConversationEntry } from '../../ipc/bindings/ConversationEntry';
import type { ConversationEvent } from '../../ipc/bindings/ConversationEvent';
import type { ConversationKind } from '../../ipc/bindings/ConversationKind';
import type { ConversationItem } from '../../ipc/bindings/ConversationItem';
import type { DuplicateSide } from '../../ipc/bindings/DuplicateSide';
import type { EventKind } from '../../ipc/bindings/EventKind';
import type { LockReason } from '../../ipc/bindings/LockReason';
import type { NewSince } from '../../ipc/bindings/NewSince';
import type { ConversationAuthor } from '../../ipc/bindings/ConversationAuthor';
import type { LinkedCommit } from '../../ipc/bindings/LinkedCommit';
import type { LinkedDiscussion } from '../../ipc/bindings/LinkedDiscussion';
import type { LinkedProject } from '../../ipc/bindings/LinkedProject';
import type { LinkedSubject } from '../../ipc/bindings/LinkedSubject';
import type { SubjectState } from '../../ipc/bindings/SubjectState';
import { AuthorTag } from '../author-tag';
import { InlineCode } from '../inline-code';
import { LinkDelegation } from '../link-delegation';
import { SanitizedHtml } from '../sanitized-html';
import { collapseToEvents, condenseLongThread, expandRuns, foldEnd, isEntry, SHOWN_AT_EACH_END, type Segment } from './collapse-to-events';
import { CommitCheckMark } from './commit-check-mark';
import { groupTimeline, type LabelSegment, type TimelineUnit } from './group-timeline';
import { markMentions } from './mark-mentions';
import { initialExpandedRuns, rememberExpandedRuns } from './expanded-runs';
import { MinimizedComment } from './minimized-comment';
import { RepositoryLabel } from './repository-label';
import { SubjectStateLabel } from './subject-state-label';
import { Link } from '../link';
import { sizedAvatarUrl } from '../sized-avatar-url';
import { type DiffLine, parseDiffHunk } from './diff-hunk';
import styles from './conversation-timeline.module.css';

const GHOST: ConversationAuthor = { login: 'ghost', avatarUrl: 'https://github.com/ghost.png', isBot: false, association: null };

const EVENT_ICONS: Record<EventKind['event'], ReactNode> = {
  merged: <GitMergeIcon />,
  closed: <IssueClosedIcon />,
  reopened: <IssueReopenedIcon />,
  reviewRequested: <EyeIcon />,
  assigned: <PersonIcon />,
  headRefForcePushed: <RepoPushIcon />,
  readyForReview: <EyeIcon />,
  convertToDraft: <GitPullRequestDraftIcon />,
  connected: <CrossReferenceIcon />,
  disconnected: <CrossReferenceIcon />,
  crossReferenced: <CrossReferenceIcon />,
  referenced: <GitCommitIcon />,
  headRefDeleted: <GitBranchIcon />,
  headRefRestored: <GitBranchIcon />,
  locked: <LockIcon />,
  unlocked: <KeyIcon />,
  autoMergeEnabled: <GitPullRequestIcon />,
  autoMergeDisabled: <GitPullRequestIcon />,
  transferred: <ArrowRightIcon />,
  pinned: <PinIcon />,
  unpinned: <PinIcon />,
  addedToProject: <TableIcon />,
  removedFromProject: <TableIcon />,
  projectStatusChanged: <TableIcon />,
  convertedFromDraft: <TableIcon />,
  parentIssueAdded: <IssueTrackedByIcon />,
  parentIssueRemoved: <IssueTrackedByIcon />,
  subIssueAdded: <IssueTracksIcon />,
  subIssueRemoved: <IssueTracksIcon />,
  issueTypeAdded: <IssueOpenedIcon />,
  issueTypeRemoved: <IssueOpenedIcon />,
  issueTypeChanged: <IssueOpenedIcon />,
  issueFieldAdded: <ListUnorderedIcon />,
  issueFieldChanged: <ListUnorderedIcon />,
  issueFieldRemoved: <ListUnorderedIcon />,
  blockedByAdded: <BlockedIcon />,
  blockedByRemoved: <BlockedIcon />,
  blockingAdded: <BlockedIcon />,
  blockingRemoved: <BlockedIcon />,
  convertedToDiscussion: <CommentDiscussionIcon />,
  commentDeleted: <TrashIcon />,
  userBlocked: <DotFillIcon />,
  deployed: <RocketIcon />,
  deploymentEnvironmentChanged: <RocketIcon />,
  commentPinned: <PinIcon />,
  commentUnpinned: <PinIcon />,
  addedToMergeQueue: <GitMergeIcon />,
  removedFromMergeQueue: <GitMergeIcon />,
  addedToStack: <StackIcon />,
  removedFromStack: <StackIcon />,
  baseRefDeleted: <GitBranchIcon />,
  baseRefForcePushed: <RepoPushIcon />,
  automaticBaseChangeSucceeded: <GitBranchIcon />,
  automaticBaseChangeFailed: <GitBranchIcon />,
  markedAsDuplicate: <DuplicateIcon />,
  unmarkedAsDuplicate: <DuplicateIcon />,
  labeled: <TagIcon />,
  unlabeled: <TagIcon />,
  milestoned: <MilestoneIcon />,
  demilestoned: <MilestoneIcon />,
  renamedTitle: <PencilIcon />,
  baseRefChanged: <GitBranchIcon />,
  unassigned: <PersonIcon />,
  reviewRequestRemoved: <EyeIcon />,
  reviewDismissed: <XCircleFillIcon />,
};

/** GitHub's state colors: merged is purple, a closed pull request is red, an issue closed as completed is purple, and an issue closed any other way is gray, and a reopened issue or pull request is green. */
function EventBadge({ kind, event }: { kind: ConversationKind; event: ConversationEvent }) {
  if (event.event === 'merged') {
    return (
      <Timeline.Badge variant="done">
        <GitMergeIcon />
      </Timeline.Badge>
    );
  }
  if (event.event === 'closed' && kind === 'pullRequest') {
    return (
      <Timeline.Badge variant="closed">
        <GitPullRequestClosedIcon />
      </Timeline.Badge>
    );
  }
  if (event.event === 'closed' && kind === 'issue') {
    if (event.closeReason === 'completed') {
      return (
        <Timeline.Badge variant="done">
          <IssueClosedIcon />
        </Timeline.Badge>
      );
    }
    return <Timeline.Badge>{event.closeReason === null ? <IssueClosedIcon /> : <SkipIcon />}</Timeline.Badge>;
  }
  if (event.event === 'reopened') {
    return <Timeline.Badge variant="open">{EVENT_ICONS.reopened}</Timeline.Badge>;
  }
  return <Timeline.Badge>{EVENT_ICONS[event.event]}</Timeline.Badge>;
}

/** One commit pushed to a pull request: its author (the account's avatar, else GitHub's default avatar named by the commit's author line), its headline, and its short hash, the last two linking to the commit. */
function CommitLine({
  commit,
  author,
  authorName,
  checkState = null,
}: {
  commit: { url: string; headline: string; abbreviatedOid: string; repository?: string | null };
  author: ConversationAuthor | null;
  authorName: string | null;
  checkState?: CheckRollupState | null;
}) {
  return (
    <span className={styles.commitLine}>
      {author !== null ? (
        <Avatar loading="lazy" src={sizedAvatarUrl(author.avatarUrl)} size={20} alt={author.login} />
      ) : (
        <span role="img" aria-label={authorName ?? 'Unknown author'} title={authorName ?? undefined} className={styles.defaultAvatar}>
          <MarkGithubIcon size={14} />
        </span>
      )}
      <Link href={commit.url} variant="muted" className={styles.commitHeadline}>
        {commit.headline}
      </Link>
      <span className={styles.commitEnd}>
        <CommitCheckMark state={checkState} />
        <Link href={commit.url} variant="muted" className={styles.sha}>
          {commit.repository == null ? '' : `${commit.repository}@`}
          {commit.abbreviatedOid}
        </Link>
      </span>
    </span>
  );
}

const CLOSED_AS: Record<CloseReason, string> = {
  completed: 'completed',
  'not-planned': 'not planned',
  duplicate: 'duplicate',
};

/** The title of an issue or pull request, then its `#12` (`owner/repo#12` in another repository) in muted text, on a line under the event. */
function LinkedReference({ linked, state = null, closeReason = null }: { linked: LinkedSubject; state?: SubjectState | null; closeReason?: CloseReason | null }) {
  return (
    <span className={styles.linkedReference}>
      <Link href={linked.url} variant="text" className={styles.linkedTitle}>
        {linked.title}{' '}
        <span className={styles.linkedNumber}>
          {linked.repository ?? ''}#{linked.number}
        </span>
      </Link>
      {state !== null && <SubjectStateLabel kind={linked.kind} state={state} closeReason={closeReason} size="small" />}
    </span>
  );
}

/** `#12`, or `owner/repo#12` in another repository, linking to the issue or pull request. */
function SubjectLink({ linked }: { linked: LinkedSubject }) {
  return (
    <Link href={linked.url} variant="text">
      {linked.repository ?? ''}#{linked.number}
    </Link>
  );
}

/** A short hash (`owner/repo@1a2b3c4` in another repository) linking to the commit. */
function CommitLink({ commit }: { commit: LinkedCommit }) {
  return (
    <Link href={commit.url} variant="text">
      {commit.repository === null ? '' : `${commit.repository}@`}
      {commit.abbreviatedOid}
    </Link>
  );
}

/** `stack #12`, linking to the stack of the pull request at `htmlUrl`. */
function StackLink({ htmlUrl, stackNumber }: { htmlUrl: string; stackNumber: number }) {
  return (
    <Link href={htmlUrl.replace(/\/pull\/\d+$/, `/stack/${stackNumber}`)} variant="text">
      stack #{stackNumber}
    </Link>
  );
}

function ProjectLink({ project }: { project: LinkedProject }) {
  return (
    <Link href={project.url} variant="text" className={styles.projectLink}>
      <TableIcon size={16} className={styles.projectIcon} />
      {project.title}
    </Link>
  );
}

function DiscussionLink({ discussion }: { discussion: LinkedDiscussion }) {
  return (
    <Link href={discussion.url} variant="text">
      #{discussion.number}
    </Link>
  );
}

const BLOCK_DURATIONS: Record<BlockDuration, string> = {
  oneDay: ' for 1 day',
  threeDays: ' for 3 days',
  oneWeek: ' for 1 week',
  oneMonth: ' for 1 month',
  permanent: '',
};

function CloserLink({ closer }: { closer: Closer }) {
  return closer.kind === 'commit' ? <CommitLink commit={closer.commit} /> : <SubjectLink linked={closer.pullRequest} />;
}

/** GitHub's wording for a duplicate mark: it names the canonical when this is the duplicate, and the duplicate when this is the canonical. */
function duplicateVerb(action: 'marked' | 'unmarked', side: DuplicateSide, other: LinkedSubject): ReactNode {
  return side === 'duplicate' ? (
    <>
      {action} this as a duplicate of <SubjectLink linked={other} />
    </>
  ) : (
    <>
      {action} <SubjectLink linked={other} /> as a duplicate of this
    </>
  );
}

const LOCK_REASONS: Record<LockReason, string> = {
  offTopic: 'off-topic',
  resolved: 'resolved',
  spam: 'spam',
  tooHeated: 'too heated',
};

/** A force push to the head or base branch. `branch` is the noun that follows the branch name. */
function forcePush(event: { refName: string | null; beforeOid: string | null; afterOid: string | null }, branch: string) {
  return (
    <>
      force-pushed{' '}
      {event.refName === null ? (
        `the ${branch}`
      ) : (
        <>
          the <BranchName as="span">{event.refName}</BranchName> {branch}
        </>
      )}
      {event.beforeOid !== null && (
        <>
          {' '}
          from <InlineCode>{event.beforeOid}</InlineCode>
        </>
      )}
      {event.afterOid !== null && (
        <>
          {' '}
          to <InlineCode>{event.afterOid}</InlineCode>
        </>
      )}
    </>
  );
}

/** GitHub's timeline wording. A reviewer or assignee GitHub no longer returns reads as ghost, like a deleted account. */
function eventVerb(event: ConversationEvent, kind: ConversationKind, htmlUrl: string): ReactNode {
  switch (event.event) {
    case 'merged':
      return (
        <>
          merged{' '}
          {event.commit === null ? (
            'this'
          ) : (
            <>
              commit <CommitLink commit={event.commit} />
            </>
          )}
          {event.refName !== null && (
            <>
              {' '}
              into <BranchName as="span">{event.refName}</BranchName>
            </>
          )}
        </>
      );
    case 'closed':
      return (
        <>
          closed this
          {event.closeReason !== null && (
            <>
              {' '}
              as {event.closeReason === 'duplicate' ? 'a ' : null}
              <span className={styles.closeReason}>{CLOSED_AS[event.closeReason]}</span>
            </>
          )}
          {event.duplicateOf !== null && (
            <>
              {' '}
              of <SubjectLink linked={event.duplicateOf} />
            </>
          )}
          {event.closer !== null && (
            <>
              {' '}
              in <CloserLink closer={event.closer} />
            </>
          )}
        </>
      );
    case 'reopened':
      return 'reopened this';
    case 'reviewRequested':
      return (
        <>
          requested a review from <span className={styles.identity}>{event.subject ?? GHOST.login}</span>
        </>
      );
    case 'assigned':
      return event.subject !== null && event.subject === event.actor ? (
        'self-assigned this'
      ) : (
        <>
          assigned <span className={styles.identity}>{event.subject ?? GHOST.login}</span>
        </>
      );
    case 'headRefForcePushed':
      return forcePush(event, 'branch');
    case 'baseRefForcePushed':
      return forcePush(event, 'base branch');
    case 'deployed':
      return `deployed to ${event.environment}`;
    case 'deploymentEnvironmentChanged':
      return `changed the deployment environment to ${event.environment}`;
    case 'commentPinned':
      return (
        <>
          pinned{' '}
          <Link href={event.commentUrl} variant="text">
            a comment
          </Link>
        </>
      );
    case 'commentUnpinned':
      return (
        <>
          unpinned{' '}
          <Link href={event.commentUrl} variant="text">
            a comment
          </Link>
        </>
      );
    case 'addedToMergeQueue':
      return 'added this pull request to the merge queue';
    case 'removedFromMergeQueue':
      return event.reason === null ? 'removed this pull request from the merge queue' : `removed this pull request from the merge queue due to ${event.reason}`;
    case 'addedToStack':
      return event.stackNumber === null ? (
        'added this pull request to a stack'
      ) : (
        <>
          added this pull request to <StackLink htmlUrl={htmlUrl} stackNumber={event.stackNumber} />
        </>
      );
    case 'removedFromStack':
      return event.stackNumber === null ? (
        'removed this pull request from a stack'
      ) : (
        <>
          removed this pull request from <StackLink htmlUrl={htmlUrl} stackNumber={event.stackNumber} />
        </>
      );
    case 'baseRefDeleted':
      return event.refName === null ? (
        'deleted the base branch'
      ) : (
        <>
          deleted the <BranchName as="span">{event.refName}</BranchName> base branch
        </>
      );
    case 'automaticBaseChangeSucceeded':
      return (
        <>
          automatically changed the base branch from <BranchName as="span">{event.oldBase}</BranchName> to <BranchName as="span">{event.newBase}</BranchName>
        </>
      );
    case 'automaticBaseChangeFailed':
      return (
        <>
          failed to automatically change the base branch from <BranchName as="span">{event.oldBase}</BranchName> to <BranchName as="span">{event.newBase}</BranchName>
        </>
      );
    case 'readyForReview':
      return 'marked this pull request as ready for review';
    case 'convertToDraft':
      return 'marked this pull request as draft';
    case 'connected':
      return event.linked.kind === 'pullRequest' ? 'linked a pull request that will close this issue' : 'linked an issue that may be closed by this pull request';
    case 'disconnected':
      return event.linked.kind === 'pullRequest' ? 'removed a link to a pull request' : 'removed a link to an issue';
    case 'crossReferenced': {
      const mentioned = `mentioned this ${kind === 'pullRequest' ? 'pull request' : 'issue'}`;
      return event.willCloseTarget ? `${mentioned} in a pull request that will close it` : mentioned;
    }
    case 'headRefDeleted':
      return (
        <>
          deleted the <BranchName as="span">{event.refName}</BranchName> branch
        </>
      );
    case 'headRefRestored':
      return (
        <>
          restored the <BranchName as="span">{event.refName}</BranchName> branch
        </>
      );
    case 'locked':
      return event.reason === null ? 'locked and limited conversation to collaborators' : `locked as ${LOCK_REASONS[event.reason]} and limited conversation to collaborators`;
    case 'unlocked':
      return 'unlocked this conversation';
    case 'autoMergeEnabled':
      return event.method === 'merge' ? 'enabled auto-merge' : `enabled auto-merge (${event.method})`;
    case 'autoMergeDisabled':
      return event.reason === null ? 'disabled auto-merge' : `disabled auto-merge: ${event.reason}`;
    case 'transferred':
      return event.fromRepository === null ? (
        'transferred this issue'
      ) : (
        <>
          transferred this issue from <span className={styles.identity}>{event.fromRepository}</span>
        </>
      );
    case 'pinned':
      return 'pinned this issue';
    case 'unpinned':
      return 'unpinned this issue';
    case 'addedToProject':
      return (
        <>
          added this to <ProjectLink project={event.project} />
        </>
      );
    case 'removedFromProject':
      return (
        <>
          removed this from <ProjectLink project={event.project} />
        </>
      );
    case 'projectStatusChanged':
      return (
        <>
          moved this from {event.previousStatus} to {event.status} in <ProjectLink project={event.project} />
        </>
      );
    case 'convertedFromDraft':
      return (
        <>
          converted this from a draft in <ProjectLink project={event.project} />
        </>
      );
    case 'parentIssueAdded':
      return (
        <>
          added <SubjectLink linked={event.parent} /> as a parent issue
        </>
      );
    case 'parentIssueRemoved':
      return (
        <>
          removed <SubjectLink linked={event.parent} /> as a parent issue
        </>
      );
    case 'subIssueAdded':
      return (
        <>
          added <SubjectLink linked={event.subIssue} /> as a sub-issue
        </>
      );
    case 'subIssueRemoved':
      return (
        <>
          removed <SubjectLink linked={event.subIssue} /> as a sub-issue
        </>
      );
    case 'blockedByAdded':
      return (
        <>
          marked this as blocked by <SubjectLink linked={event.blockingIssue} />
        </>
      );
    case 'blockedByRemoved':
      return (
        <>
          unmarked this as blocked by <SubjectLink linked={event.blockingIssue} />
        </>
      );
    case 'blockingAdded':
      return (
        <>
          marked this as blocking <SubjectLink linked={event.blockedIssue} />
        </>
      );
    case 'blockingRemoved':
      return (
        <>
          unmarked this as blocking <SubjectLink linked={event.blockedIssue} />
        </>
      );
    case 'convertedToDiscussion':
      return (
        <>
          converted this issue into discussion <DiscussionLink discussion={event.discussion} />
        </>
      );
    case 'commentDeleted':
      return event.author === null ? (
        'deleted a comment'
      ) : (
        <>
          deleted a comment from <span className={styles.identity}>{event.author}</span>
        </>
      );
    case 'userBlocked':
      return (
        <>
          blocked <span className={styles.identity}>{event.user}</span>
          {BLOCK_DURATIONS[event.duration]}
        </>
      );
    case 'issueTypeAdded':
      return (
        <>
          added the <span className={styles.identity}>{event.issueType}</span> issue type
        </>
      );
    case 'issueTypeRemoved':
      return (
        <>
          removed the <span className={styles.identity}>{event.issueType}</span> issue type
        </>
      );
    case 'issueTypeChanged':
      return (
        <>
          changed the issue type from <span className={styles.identity}>{event.previousIssueType}</span> to <span className={styles.identity}>{event.issueType}</span>
        </>
      );
    case 'issueFieldAdded':
      return (
        <>
          set <span className={styles.identity}>{event.field}</span> to <span className={styles.identity}>{event.value}</span>
        </>
      );
    case 'issueFieldChanged':
      return (
        <>
          changed <span className={styles.identity}>{event.field}</span> from <span className={styles.identity}>{event.previousValue ?? 'none'}</span> to <span className={styles.identity}>{event.value ?? 'none'}</span>
        </>
      );
    case 'issueFieldRemoved':
      return event.value === null ? (
        <>
          cleared <span className={styles.identity}>{event.field}</span>
        </>
      ) : (
        <>
          removed <span className={styles.identity}>{event.value}</span> from <span className={styles.identity}>{event.field}</span>
        </>
      );
    case 'markedAsDuplicate':
      return duplicateVerb('marked', event.side, event.other);
    case 'unmarkedAsDuplicate':
      return duplicateVerb('unmarked', event.side, event.other);
    case 'labeled':
      return (
        <>
          added the <RepositoryLabel label={event.label} /> label
        </>
      );
    case 'unlabeled':
      return (
        <>
          removed the <RepositoryLabel label={event.label} /> label
        </>
      );
    case 'milestoned':
      return (
        <>
          added this to the <span className={styles.identity}>{event.title}</span> milestone
        </>
      );
    case 'demilestoned':
      return (
        <>
          removed this from the <span className={styles.identity}>{event.title}</span> milestone
        </>
      );
    case 'renamedTitle':
      return <>changed the title</>;
    case 'baseRefChanged':
      return (
        <>
          changed the base branch from <BranchName as="span">{event.previousRef}</BranchName> to <BranchName as="span">{event.currentRef}</BranchName>
        </>
      );
    case 'unassigned':
      return (
        <>
          unassigned <span className={styles.identity}>{event.subject ?? GHOST.login}</span>
        </>
      );
    case 'reviewRequestRemoved':
      return (
        <>
          removed the request for review from <span className={styles.identity}>{event.subject ?? GHOST.login}</span>
        </>
      );
    case 'reviewDismissed': {
      // GitHub calls a review a push made stale "stale review" and names the commit; a manual dismissal is just "review".
      const noun = event.staleCommit === null ? 'review' : 'stale review';
      return (
        <>
          dismissed{' '}
          {event.reviewAuthor === null ? (
            <>
              a{' '}
              {event.reviewUrl === null ? (
                noun
              ) : (
                <Link href={event.reviewUrl} variant="text">
                  {noun}
                </Link>
              )}
            </>
          ) : (
            <>
              <span className={styles.identity}>{event.reviewAuthor}</span>&apos;s{' '}
              {event.reviewUrl === null ? (
                noun
              ) : (
                <Link href={event.reviewUrl} variant="text">
                  {noun}
                </Link>
              )}
            </>
          )}
          {event.staleCommit !== null && (
            <>
              {' '}
              via <CommitLink commit={event.staleCommit} />
            </>
          )}
          {event.message !== null && `: ${event.message}`}
        </>
      );
    }
  }
}

const REVIEW_STATES: Record<string, { text: string; variant: 'success' | 'danger' | 'default'; icon: ReactNode }> = {
  APPROVED: { text: 'Approved', variant: 'success', icon: <CheckCircleFillIcon size={12} /> },
  CHANGES_REQUESTED: { text: 'Changes requested', variant: 'danger', icon: <XCircleFillIcon size={12} /> },
  COMMENTED: { text: 'Commented', variant: 'default', icon: <CommentIcon size={12} /> },
  DISMISSED: { text: 'Dismissed', variant: 'default', icon: <XCircleFillIcon size={12} /> },
  PENDING: { text: 'Pending', variant: 'default', icon: <CommentIcon size={12} /> },
};

const REVIEW_ACTIVITIES: Record<string, { text: string; variant?: 'success' | 'danger'; icon: ReactNode }> = {
  APPROVED: { text: 'approved these changes', variant: 'success', icon: <CheckIcon /> },
  CHANGES_REQUESTED: { text: 'requested changes', variant: 'danger', icon: <DiffAddedIcon /> },
  COMMENTED: { text: 'reviewed', icon: <EyeIcon /> },
};

function reviewState(raw: string) {
  return REVIEW_STATES[raw] ?? { text: raw.toLowerCase().replace(/_/g, ' '), variant: 'default' as const, icon: <FileDiffIcon size={12} /> };
}

function reviewActivity(entry: ConversationEntry) {
  return entry.type === 'review' && entry.reviewState !== null ? (REVIEW_ACTIVITIES[entry.reviewState] ?? null) : null;
}

const PREVIOUS_REVIEW_STATES: Record<string, string> = {
  APPROVED: 'previously approved',
  CHANGES_REQUESTED: 'previously requested changes',
  COMMENTED: 'previously commented',
};

const NEW_DIVIDER_TEXT = 'New since you last read';

/** The login of who wrote the item or caused the event. */
function actorOf(item: ConversationItem): string | null {
  return item.type === 'event' ? item.actor : (item.author?.login ?? null);
}

/**
 * Returns the id of the first item new to the reader (`login`), in reading order: one created after the read time, or a commit that follows
 * the head commit the reader had seen, whatever its date. Replies and review comments count, and what the reader did does not. After a force
 * push that commit may be gone, and only dates decide.
 */
export function firstNewItemId(items: ConversationItem[], newSince: NewSince | null, login: string | null): string | null {
  if (newSince === null) {
    return null;
  }
  const since = Date.parse(newSince.time);
  let pastSeenHead = false;
  for (const item of items) {
    const isOwn = login !== null && actorOf(item) === login;
    if (!isOwn && (Date.parse(item.createdAt) > since || (pastSeenHead && item.type === 'commit'))) {
      return item.id;
    }
    if (item.type === 'commit' && newSince.headOid?.startsWith(item.abbreviatedOid)) {
      pastSeenHead = true;
    }
    const nested = isEntry(item) ? firstNewItemId(item.children, newSince, login) : null;
    if (nested !== null) {
      return nested;
    }
  }
  return null;
}

export function NewDivider({ label = NEW_DIVIDER_TEXT }: { label?: string }) {
  return (
    <div role="separator" aria-label={label} className={styles.newDivider}>
      {label}
    </div>
  );
}

function MoreOnGithub({ href }: { href: string }) {
  return (
    <p className={styles.more}>
      <Link href={href} variant="inline">
        More on GitHub
      </Link>
    </p>
  );
}

function segmentKey(segment: Segment): string {
  switch (segment.kind) {
    case 'shown':
      return segment.item.id;
    case 'hidden':
      return `hidden:${segment.items[0].id}`;
    case 'unavailable':
      return `unavailable:${segment.event.id}`;
  }
}

type Expansion = {
  onExpand: (firstId: string) => void;
  /** The first item of the run expanded last. It takes focus, since the Load more button that held it is gone. */
  focusId: string | null;
};

function focusProps(id: string, focusId: string | null) {
  return { 'data-item-id': id, tabIndex: id === focusId ? -1 : undefined };
}

const UNAVAILABLE_TEXT = 'This activity is no longer available.';

/** GitHub's centered "N hidden items" box on a line across the timeline, with Load more under the count. */
function HiddenRun({ items, onExpand }: { items: ConversationItem[]; onExpand: (firstId: string) => void }) {
  return (
    <div className={styles.hiddenRun}>
      <div className={styles.hiddenBox}>
        <span>{items.length === 1 ? '1 hidden item' : `${items.length} hidden items`}</span>
        <Link variant="standalone" as="button" onClick={() => onExpand(items[0].id)}>
          Load more
        </Link>
      </div>
    </div>
  );
}

const DIFF_LINE_CLASS = { hunk: styles.diffHunk, added: styles.diffAdded, removed: styles.diffRemoved, context: styles.diffLine } as const;

function DiffLineText({ line }: { line: DiffLine }) {
  let cursor = line.marker.length;
  const parts: ReactNode[] = [];
  line.changed.forEach(([start, end]) => {
    parts.push(line.text.slice(cursor, start));
    parts.push(
      <span key={start} className={line.kind === 'added' ? styles.diffWordAdded : styles.diffWordRemoved}>
        {line.text.slice(start, end)}
      </span>
    );
    cursor = end;
  });
  parts.push(line.text.slice(cursor));
  return <>{parts}</>;
}

function ReviewDiff({ hunk }: { hunk: string }) {
  return (
    <pre className={styles.diff} role="region" aria-label="Diff">
      <code>
        {parseDiffHunk(hunk).map((line, index) => (
          <span key={index} className={DIFF_LINE_CLASS[line.kind]}>
            <span className={styles.diffGutter} data-diff-gutter>
              <span aria-hidden="true" className={styles.diffNumber}>
                {line.oldNumber}
              </span>
              <span aria-hidden="true" className={styles.diffNumber}>
                {line.newNumber}
              </span>
              {line.label && <VisuallyHidden>{line.label}, </VisuallyHidden>}
            </span>
            <span className={styles.diffMarker}>{line.marker}</span>
            <DiffLineText line={line} />
            {'\n'}
          </span>
        ))}
      </code>
    </pre>
  );
}

/** The login of whoever wrote a post or caused an event, with GitHub's bot label after a GitHub App account. */
function AccountName({ login, isBot }: Pick<ConversationAuthor, 'login' | 'isBot'>) {
  return (
    <>
      <span className={styles.identity}>{login}</span>
      {isBot && (
        <>
          {' '}
          <Label variant="secondary">Bot</Label>
        </>
      )}
    </>
  );
}

/** The author tag closes a comment's header, as on GitHub. */
function HeaderTag({ author }: { author: ConversationAuthor }) {
  return (
    <span className={styles.headerTag}>
      <AuthorTag association={author.association} />
    </span>
  );
}

type SegmentContext = { htmlUrl: string; firstNewId: string | null; expansion: Expansion };

type CommentBoxProps = SegmentContext & { entry: ConversationEntry; childSegments: Segment[]; reviewCommentHeader?: boolean; headerAvatar?: boolean };

function CommentBox({ entry, childSegments, htmlUrl, firstNewId, expansion, reviewCommentHeader = false, headerAvatar = false }: CommentBoxProps) {
  const author = entry.author ?? GHOST;
  const state = entry.reviewState === null || reviewCommentHeader ? null : reviewState(entry.reviewState);
  const previousState = entry.previousReviewState === null || reviewCommentHeader ? undefined : PREVIOUS_REVIEW_STATES[entry.previousReviewState];
  const login = useSessionStore((store) => store.session?.account?.login ?? null);
  const isReview = entry.type === 'review';
  // A review's own box holds only its comment. Its threads go below it, unless this box is the review activity's card, which draws them itself.
  const threadsBelow = isReview && !reviewCommentHeader;
  return (
    <>
      <div className={styles.box}>
        <MinimizedComment
          minimized={entry.minimized}
          header={
            <Stack direction="horizontal" wrap="wrap" align="center" gap="condensed" paddingBlock="condensed" paddingInline="normal" className={styles.boxHeader}>
              {/* The avatar beside the box takes over from 768px. This one is decorative: the login follows it. */}
              {headerAvatar && <Avatar loading="lazy" className={styles.headerAvatar} src={sizedAvatarUrl(author.avatarUrl)} size={24} alt="" />}
              <AccountName login={author.login} isBot={author.isBot} />
              {reviewCommentHeader ? <span>left a comment</span> : <RelativeTime date={new Date(entry.createdAt)} />}
              {state && (
                <Label variant={state.variant}>
                  <span className={styles.stateLabel}>
                    {state.icon}
                    {state.text}
                  </span>
                </Label>
              )}
              {previousState !== undefined && <span>{previousState}</span>}
              <HeaderTag author={author} />
            </Stack>
          }
        >
          {entry.bodyHtml.trim() !== '' && <CommentBody html={entry.bodyHtml} login={login} />}
        </MinimizedComment>
        {!isReview && childSegments.length > 0 && (
          <ul className={styles.children} aria-label="Replies">
            {childSegments.map((segment) => (
              <ChildSegment key={segmentKey(segment)} segment={segment} firstNewId={firstNewId} expansion={expansion} />
            ))}
          </ul>
        )}
        {!isReview && entry.truncated && <MoreOnGithub href={htmlUrl} />}
      </div>
      {threadsBelow && <ReviewComments entry={entry} childSegments={childSegments} htmlUrl={htmlUrl} firstNewId={firstNewId} expansion={expansion} />}
    </>
  );
}

/**
 * Puts a short message where a comment image didn't load. A link around the image stays, since it opens the upload on
 * GitHub. The alt text comes from the comment, so it is only ever set as text.
 */
export function showImageFailed(image: HTMLImageElement) {
  const placeholder = document.createElement('span');
  placeholder.className = styles.imageFailed;
  placeholder.textContent = 'Image failed to load';
  // "image" is what GitHub writes for an upload nobody described.
  if (image.alt !== '' && image.alt.toLowerCase() !== 'image') {
    const description = document.createElement('span');
    description.className = styles.imageFailedAlt;
    description.textContent = `: ${image.alt}`;
    placeholder.append(description);
  }
  image.replaceWith(placeholder);
}

function CommentBody({ html, login, inThread = false }: { html: string; login: string | null; inThread?: boolean }) {
  const marked = useMemo(() => markMentions(html, login), [html, login]);
  return <SanitizedHtml className={inThread ? `markdown-body ${styles.markdown} ${styles.threadBody}` : `markdown-body ${styles.markdown}`} html={marked} />;
}

/** A review's comment threads, each its own box under the review's comment box, as on github.com. */
function ReviewComments({ entry, childSegments, htmlUrl, firstNewId, expansion }: SegmentContext & { entry: ConversationEntry; childSegments: Segment[] }) {
  return (
    <>
      {childSegments.length > 0 && (
        <ul className={styles.threads} aria-label="Review comments">
          {childSegments.map((segment) => (
            <ThreadSegment key={segmentKey(segment)} segment={segment} firstNewId={firstNewId} expansion={expansion} />
          ))}
        </ul>
      )}
      {entry.truncated && <MoreOnGithub href={htmlUrl} />}
    </>
  );
}

function ThreadSegment({ segment, firstNewId, expansion }: { segment: Segment; firstNewId: string | null; expansion: Expansion }) {
  switch (segment.kind) {
    case 'hidden':
      return (
        <li>
          <HiddenRun items={segment.items} onExpand={expansion.onExpand} />
        </li>
      );
    case 'unavailable':
      return (
        <li>
          <span className={styles.eventText}>{UNAVAILABLE_TEXT}</span>
        </li>
      );
    case 'shown': {
      const { item } = segment;
      if (!isEntry(item)) {
        throw new Error('A review holds only comments');
      }
      return (
        <li {...focusProps(item.id, expansion.focusId)}>
          {item.id === firstNewId && <NewDivider />}
          <ReviewThread entry={item} replies={segment.children} firstNewId={firstNewId} expansion={expansion} />
        </li>
      );
    }
  }
}

/** One thread: the file and diff once, then the first comment and its replies in a row, joined by a line between their avatars. */
function ReviewThread({ entry, replies, firstNewId, expansion }: { entry: ConversationEntry; replies: Segment[]; firstNewId: string | null; expansion: Expansion }) {
  return (
    <div className={styles.threadCard}>
      {entry.path && <code className={styles.path}>{entry.path}</code>}
      {entry.diffHunk && <ReviewDiff hunk={entry.diffHunk} />}
      <ul className={styles.threadComments} aria-label="Thread">
        <ThreadComment entry={entry} />
        {replies.map((segment) => {
          if (segment.kind === 'hidden') {
            return (
              <li key={segmentKey(segment)}>
                <HiddenRun items={segment.items} onExpand={expansion.onExpand} />
              </li>
            );
          }
          if (segment.kind === 'unavailable' || !isEntry(segment.item)) {
            throw new Error('A thread holds only comments');
          }
          return <ThreadComment key={segment.item.id} entry={segment.item} focusId={expansion.focusId} isFirstNew={segment.item.id === firstNewId} />;
        })}
      </ul>
    </div>
  );
}

function ThreadComment({ entry, focusId = null, isFirstNew = false }: { entry: ConversationEntry; focusId?: string | null; isFirstNew?: boolean }) {
  const author = entry.author ?? GHOST;
  const login = useSessionStore((store) => store.session?.account?.login ?? null);
  return (
    <li {...(focusId === null && !isFirstNew ? {} : focusProps(entry.id, focusId))} className={styles.threadComment}>
      {isFirstNew && <NewDivider />}
      <div className={styles.threadItem}>
        <Avatar loading="lazy" className={styles.threadAvatar} src={sizedAvatarUrl(author.avatarUrl)} size={24} alt="" />
        <MinimizedComment
          minimized={entry.minimized}
          inThread
          header={
            <div className={styles.threadHeader}>
              <Avatar loading="lazy" className={styles.threadHeaderAvatar} src={sizedAvatarUrl(author.avatarUrl)} size={24} alt="" />
              <AccountName login={author.login} isBot={author.isBot} /> <RelativeTime date={new Date(entry.createdAt)} />
              <HeaderTag author={author} />
            </div>
          }
        >
          {entry.bodyHtml.trim() !== '' && <CommentBody html={entry.bodyHtml} login={login} inThread />}
        </MinimizedComment>
      </div>
    </li>
  );
}

/** Team names in bold, joined as GitHub joins them: "a and b", or "a, b, and c". */
function TeamList({ teams }: { teams: string[] }) {
  const lastSeparator = teams.length > 2 ? ', and ' : ' and ';
  return teams.map((team, index) => (
    <Fragment key={team}>
      {index > 0 && (index === teams.length - 1 ? lastSeparator : ', ')}
      <span className={styles.identity}>{team}</span>
    </Fragment>
  ));
}

function ReviewActivity({ entry, childSegments, htmlUrl, firstNewId, expansion, focusId, activity }: CommentBoxProps & { focusId: string | null; activity: NonNullable<ReturnType<typeof reviewActivity>> }) {
  const author = entry.author ?? GHOST;
  return (
    <Timeline.Item {...focusProps(entry.id, focusId)} className={styles.reviewItem}>
      <Timeline.Avatar className={styles.reviewAvatar}>
        <Avatar loading="lazy" src={sizedAvatarUrl(author.avatarUrl)} size={40} alt={author.login} />
      </Timeline.Avatar>
      <Timeline.Badge variant={activity.variant}>{activity.icon}</Timeline.Badge>
      <Timeline.Body className={styles.reviewBody}>
        <div>
          <AccountName login={author.login} isBot={author.isBot} />{' '}
          <span>
            {activity.text}
            {entry.onBehalfOf.length > 0 && (
              <>
                {' '}
                on behalf of <TeamList teams={entry.onBehalfOf} />
              </>
            )}{' '}
            <RelativeTime date={new Date(entry.createdAt)} />
          </span>
        </div>
        {(entry.bodyHtml.trim() !== '' || entry.minimized !== null) && (
          <div className={styles.reviewCard}>
            <CommentBox entry={entry} childSegments={[]} htmlUrl={htmlUrl} firstNewId={firstNewId} expansion={expansion} reviewCommentHeader headerAvatar />
          </div>
        )}
        <ReviewComments entry={entry} childSegments={childSegments} htmlUrl={htmlUrl} firstNewId={firstNewId} expansion={expansion} />
      </Timeline.Body>
    </Timeline.Item>
  );
}

function ChildSegment({ segment, firstNewId, expansion }: { segment: Segment; firstNewId: string | null; expansion: Expansion }) {
  switch (segment.kind) {
    case 'hidden':
      return (
        <li>
          <HiddenRun items={segment.items} onExpand={expansion.onExpand} />
        </li>
      );
    case 'unavailable':
      return (
        <li>
          <span className={styles.eventText}>{UNAVAILABLE_TEXT}</span>
        </li>
      );
    case 'shown': {
      const { item } = segment;
      if (isEntry(item)) {
        return <ThreadComment entry={item} focusId={expansion.focusId} isFirstNew={item.id === firstNewId} />;
      }
      throw new Error('Only an entry is ever nested');
    }
  }
}

function EventLine({ event, kind, htmlUrl }: { event: ConversationEvent; kind: ConversationKind; htmlUrl: string }) {
  // GitHub draws a commit that references this conversation as a commit row, with no actor or verb.
  if (event.event === 'referenced') {
    return <CommitLine commit={event.commit} author={event.author} authorName={event.authorName} />;
  }
  return (
    <span className={styles.eventText}>
      <EventAvatar url={event.actorAvatarUrl} />
      <AccountName login={event.actor ?? GHOST.login} isBot={event.actorIsBot} /> {eventVerb(event, kind, htmlUrl)} <RelativeTime date={new Date(event.createdAt)} />
      {(event.event === 'connected' || event.event === 'disconnected') && <LinkedReference linked={event.linked} />}
      {event.event === 'crossReferenced' && <LinkedReference linked={event.source} state={event.sourceState} closeReason={event.sourceCloseReason} />}
      {event.event === 'renamedTitle' && (
        <span className={styles.titleChange}>
          <del>{event.previousTitle}</del>
          <span>{event.currentTitle}</span>
        </span>
      )}
    </span>
  );
}

/** The avatar before a login in a line of text. The login names the person, so the image has no text of its own. */
function EventAvatar({ url }: { url: string | null }) {
  return url === null ? null : <Avatar loading="lazy" className={styles.eventAvatar} src={sizedAvatarUrl(url)} size={20} alt="" />;
}

/** One line for several label changes by one actor, worded as GitHub words it: the added labels, then the removed ones, then "labels". */
function LabelsLine({ changes }: { changes: LabelSegment[] }) {
  const [{ item: first }] = changes;
  const added = changes.filter(({ item }) => item.event === 'labeled');
  const removed = changes.filter(({ item }) => item.event === 'unlabeled');
  const pills = (group: LabelSegment[]) =>
    group.map(({ item }) => (
      <Fragment key={item.id}>
        {' '}
        <RepositoryLabel label={item.label} />
      </Fragment>
    ));
  return (
    <span className={styles.eventText}>
      <EventAvatar url={first.actorAvatarUrl} />
      <AccountName login={first.actor ?? GHOST.login} isBot={first.actorIsBot} />
      {added.length > 0 && <> added{pills(added)}</>}
      {added.length > 0 && removed.length > 0 && ' and'}
      {removed.length > 0 && <> removed{pills(removed)}</>} labels <RelativeTime date={new Date(first.createdAt)} />
    </span>
  );
}

/** GitHub's "added N commits" heading over a run of commits. A single commit has none. */
function CommitsHeading({ author, avatarUrl, count }: { author: string | null; avatarUrl: string | null; count: number }) {
  return (
    <Timeline.Item className={styles.eventItem}>
      <Timeline.Badge>
        <RepoPushIcon />
      </Timeline.Badge>
      <Timeline.Body>
        <span className={styles.eventText}>
          <EventAvatar url={avatarUrl} />
          <span className={styles.identity}>{author ?? GHOST.login}</span> added {count} commits
        </span>
      </Timeline.Body>
    </Timeline.Item>
  );
}

/** The first commit of a run is a full timeline item, as on GitHub. The commits after it are condensed: a small badge and tighter spacing. */
function CommitRow({ commit, headCommit, focusId, condensed }: { commit: ConversationCommit; headCommit: HeadCommit | null; focusId: string | null; condensed: boolean }) {
  // A saved result goes stale, because a finished check doesn't move the thread's update time.
  const checkState = headCommit?.oid.startsWith(commit.abbreviatedOid) ? headCommit.state : commit.checkState;
  return (
    <Timeline.Item {...focusProps(commit.id, focusId)} condensed={condensed} className={styles.eventItem}>
      <Timeline.Badge>
        <GitCommitIcon />
      </Timeline.Badge>
      <Timeline.Body>
        <CommitLine commit={commit} author={commit.author} authorName={commit.authorName} checkState={checkState} />
      </Timeline.Body>
    </Timeline.Item>
  );
}

/** The pull request's head commit and its current overall check result. A `null` state means it has no checks. */
export type HeadCommit = { oid: string; state: CheckRollupState | null };

function firstItemId(unit: TimelineUnit): string | null {
  switch (unit.kind) {
    case 'commits':
      return unit.commits[0].item.id;
    case 'labels':
      return unit.changes[0].item.id;
    case 'segment':
      return unit.segment.kind === 'shown' ? unit.segment.item.id : null;
  }
}

/** Whether GitHub's line under a pull request's merge or close shows: something follows the event, and it doesn't start with a line of its own. GitHub draws none on an issue. */
function hasBreakAfter(kind: ConversationKind, unit: TimelineUnit, next: TimelineUnit | undefined, firstNewId: string | null): boolean {
  const event = unit.kind === 'segment' && unit.segment.kind === 'shown' && unit.segment.item.type === 'event' ? unit.segment.item.event : null;
  const endsPullRequest = kind === 'pullRequest' && (event === 'merged' || event === 'closed');
  if (!endsPullRequest || next === undefined) {
    return false;
  }
  const isHiddenRun = next.kind === 'segment' && next.segment.kind === 'hidden';
  return !isHiddenRun && (firstNewId === null || firstItemId(next) !== firstNewId);
}

type ConversationTimelineProps = {
  /** The open list item. A page that replaces this one expands the same hidden runs of it. */
  itemKey?: string;
  conversation: Conversation;
  /** What the reader had seen when the thread was opened. A divider sits before the first new item. */
  newSince?: NewSince | null;
  /** GitHub confirmed this copy. A saved copy may be much shorter than the thread, so it doesn't count as what the reader has seen. */
  confirmed?: boolean;
  /** The live result for the head commit, shown in place of its saved one. `null` until the checks answer, and after they fail. */
  headCommit?: HeadCommit | null;
  /**
   * An attention item's events. When set, only they show, and the rest of the conversation collapses into hidden runs.
   * `expanded` names the runs that show by their first item id, and `onExpand` asks to show one.
   */
  collapse?: { events: AttentionEventRef[]; expanded: Set<string>; onExpand: (firstId: string) => void };
  /** Ends the timeline with a dividing line, for content that follows it. The last item's rail then runs down to the line. */
  endBreak?: boolean;
};

export const ConversationTimeline = memo(function ConversationTimeline({ itemKey, conversation, newSince = null, confirmed = true, headCommit = null, collapse, endBreak = false }: ConversationTimelineProps) {
  const [focusId, setFocusId] = useState<string | null>(null);
  // The whole thread's expanded runs. They last as long as this timeline, which the pane mounts once per opened thread.
  const [wholeThreadExpanded, setWholeThreadExpanded] = useState<Set<string>>(() => initialExpandedRuns(itemKey ?? null));
  const rootRef = useRef<HTMLDivElement>(null);
  const events = collapse?.events;
  const expanded = collapse?.expanded ?? wholeThreadExpanded;
  const login = useSessionStore((store) => store.session?.account?.login ?? null);
  const firstNewId = firstNewItemId(conversation.items, newSince, login);
  // The first item shown after a long thread's hidden run. What shows stays shown while the thread is open, so it only moves earlier.
  const [shownId, setShownId] = useState<string | null>(null);
  if (confirmed && collapse === undefined) {
    const end = foldEnd(conversation.items, firstNewId, shownId);
    const nextShownId = conversation.items[Math.max(end, SHOWN_AT_EACH_END)]?.id ?? null;
    if (nextShownId !== shownId) {
      setShownId(nextShownId);
    }
  }
  useEffect(() => {
    if (itemKey !== undefined) {
      rememberExpandedRuns(itemKey, expanded);
    }
  }, [itemKey, expanded]);
  const segments = useMemo(() => expandRuns(events ? collapseToEvents(conversation.items, events) : condenseLongThread(conversation.items, firstNewId, shownId), expanded), [conversation.items, events, firstNewId, shownId, expanded]);

  useEffect(() => {
    if (focusId !== null) {
      rootRef.current?.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(focusId)}"]`)?.focus();
    }
  }, [focusId]);

  const expansion: Expansion = {
    onExpand: (firstId) => {
      if (collapse) {
        collapse.onExpand(firstId);
      } else {
        setWholeThreadExpanded((current) => new Set(current).add(firstId));
      }
      setFocusId(firstId);
    },
    focusId,
  };

  const units = groupTimeline(segments, firstNewId, expanded);

  return (
    <LinkDelegation ref={rootRef}>
      <Timeline className={styles.timeline}>
        {(conversation.branch !== null || events !== undefined) && segments.length > 0 && <Timeline.Break className={styles.timelineBreak} aria-hidden="true" />}
        {units.map((unit, index) => {
          if (unit.kind === 'commits') {
            const [first] = unit.commits;
            return (
              <Fragment key={`commits:${first.item.id}`}>
                {index > 0 && first.item.id === firstNewId && <NewDivider />}
                {unit.commits.length > 1 && <CommitsHeading author={unit.author} avatarUrl={first.item.author?.avatarUrl ?? null} count={unit.commits.length} />}
                {unit.commits.map(({ item }, position) => (
                  <CommitRow key={item.id} commit={item} headCommit={headCommit} focusId={focusId} condensed={position > 0} />
                ))}
              </Fragment>
            );
          }
          if (unit.kind === 'labels') {
            const [{ item: first }] = unit.changes;
            return (
              <Fragment key={first.id}>
                {index > 0 && first.id === firstNewId && <NewDivider />}
                <Timeline.Item {...focusProps(first.id, focusId)} className={styles.eventItem}>
                  <Timeline.Badge>
                    <TagIcon />
                  </Timeline.Badge>
                  <Timeline.Body>
                    <LabelsLine changes={unit.changes} />
                  </Timeline.Body>
                </Timeline.Item>
              </Fragment>
            );
          }
          const { segment } = unit;
          if (segment.kind === 'hidden') {
            return <HiddenRun key={segmentKey(segment)} items={segment.items} onExpand={expansion.onExpand} />;
          }
          if (segment.kind === 'unavailable') {
            return (
              <Timeline.Item key={segmentKey(segment)} className={styles.eventItem}>
                <Timeline.Badge>
                  <CircleSlashIcon />
                </Timeline.Badge>
                <Timeline.Body>
                  <span className={styles.eventText}>{UNAVAILABLE_TEXT}</span>
                </Timeline.Body>
              </Timeline.Item>
            );
          }
          const { item } = segment;
          if (item.type === 'commit') {
            throw new Error('A commit always belongs to a commit run');
          }
          const activity = isEntry(item) ? reviewActivity(item) : null;
          return (
            <Fragment key={item.id}>
              {index > 0 && item.id === firstNewId && <NewDivider />}
              {isEntry(item) ? (
                activity !== null ? (
                  <ReviewActivity entry={item} childSegments={segment.children} htmlUrl={conversation.htmlUrl} firstNewId={firstNewId} expansion={expansion} focusId={focusId} activity={activity} />
                ) : (
                  <Timeline.Item {...focusProps(item.id, focusId)} className={styles.avatarItem}>
                    <Timeline.Badge className={styles.avatarBadge}>
                      <Avatar loading="lazy" src={sizedAvatarUrl((item.author ?? GHOST).avatarUrl)} size={40} alt={(item.author ?? GHOST).login} />
                    </Timeline.Badge>
                    <Timeline.Body className={styles.avatarBody}>
                      <div className={styles.avatarPointer}>
                        <CommentBox entry={item} childSegments={segment.children} htmlUrl={conversation.htmlUrl} firstNewId={firstNewId} expansion={expansion} headerAvatar />
                      </div>
                    </Timeline.Body>
                  </Timeline.Item>
                )
              ) : (
                <Timeline.Item {...focusProps(item.id, focusId)} className={styles.eventItem}>
                  <EventBadge kind={conversation.kind} event={item} />
                  <Timeline.Body>
                    <EventLine event={item} kind={conversation.kind} htmlUrl={conversation.htmlUrl} />
                  </Timeline.Body>
                </Timeline.Item>
              )}
              {hasBreakAfter(conversation.kind, unit, units[index + 1] as TimelineUnit | undefined, firstNewId) && <Timeline.Break className={styles.timelineBreak} aria-hidden="true" />}
            </Fragment>
          );
        })}
        {endBreak && segments.length > 0 && <Timeline.Break className={styles.timelineBreak} aria-hidden="true" />}
      </Timeline>
    </LinkDelegation>
  );
});
