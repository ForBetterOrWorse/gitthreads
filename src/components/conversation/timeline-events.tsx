import {
  ArchiveIcon,
  ArrowRightIcon,
  BlockedIcon,
  CommentDiscussionIcon,
  DotFillIcon,
  DuplicateIcon,
  EyeIcon,
  CrossReferenceIcon,
  GitBranchIcon,
  GitCommitIcon,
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
import { RelativeTime, Timeline } from '@primer/react';
import { Fragment, type ReactNode } from 'react';
import type { ConversationEvent } from '../../ipc/bindings/ConversationEvent';
import type { ConversationKind } from '../../ipc/bindings/ConversationKind';
import type { EventKind } from '../../ipc/bindings/EventKind';
import type { ForcePushSegment, LabelSegment } from './group-timeline';
import { RepositoryLabel } from './repository-label';
import { CommitLine } from './commit-rows';
import { LinkedReference, eventVerb, forcePush } from './event-verb';
import { GHOST, AccountName, EventAvatar } from './timeline-parts';
import styles from './conversation-timeline.module.css';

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
  archived: <ArchiveIcon />,
  unarchived: <ArchiveIcon />,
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
export function EventBadge({ kind, event }: { kind: ConversationKind; event: ConversationEvent }) {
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

export function EventLine({ event, kind, htmlUrl }: { event: ConversationEvent; kind: ConversationKind; htmlUrl: string }) {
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

/** One line for several label changes by one actor, worded as GitHub words it: the added labels, then the removed ones, then "labels". */
export function LabelsLine({ changes }: { changes: LabelSegment[] }) {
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

/** One line for several force pushes in a row by one actor, worded as GitHub words it: how many, then the last one's commits and time. */
export function ForcePushesLine({ pushes }: { pushes: ForcePushSegment[] }) {
  const { item: last } = pushes[pushes.length - 1];
  return (
    <span className={styles.eventText}>
      <EventAvatar url={last.actorAvatarUrl} />
      <AccountName login={last.actor ?? GHOST.login} isBot={last.actorIsBot} /> {forcePush(last, 'branch', pushes.length)} <RelativeTime date={new Date(last.createdAt)} />
    </span>
  );
}
