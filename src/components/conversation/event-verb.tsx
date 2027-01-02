import { TableIcon } from '@primer/octicons-react';
import { BranchName } from '@primer/react';
import type { ReactNode } from 'react';
import type { CloseReason } from '../../ipc/bindings/CloseReason';
import type { Closer } from '../../ipc/bindings/Closer';
import type { BlockDuration } from '../../ipc/bindings/BlockDuration';
import type { ConversationEvent } from '../../ipc/bindings/ConversationEvent';
import type { ConversationKind } from '../../ipc/bindings/ConversationKind';
import type { DuplicateSide } from '../../ipc/bindings/DuplicateSide';
import type { LockReason } from '../../ipc/bindings/LockReason';
import type { LinkedCommit } from '../../ipc/bindings/LinkedCommit';
import type { LinkedDiscussion } from '../../ipc/bindings/LinkedDiscussion';
import type { LinkedProject } from '../../ipc/bindings/LinkedProject';
import type { LinkedSubject } from '../../ipc/bindings/LinkedSubject';
import type { SubjectState } from '../../ipc/bindings/SubjectState';
import { InlineCode } from '../inline-code';
import { RepositoryLabel } from './repository-label';
import { SubjectStateLabel } from './subject-state-label';
import { Link } from '../link';
import { GHOST } from './timeline-parts';
import styles from './conversation-timeline.module.css';

const CLOSED_AS: Record<CloseReason, string> = {
  completed: 'completed',
  'not-planned': 'not planned',
  duplicate: 'duplicate',
};

/** The title of an issue or pull request, then its `#12` (`owner/repo#12` in another repository) in muted text, on a line under the event. */
export function LinkedReference({ linked, state = null, closeReason = null }: { linked: LinkedSubject; state?: SubjectState | null; closeReason?: CloseReason | null }) {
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

/** A force push to the head or base branch. `branch` is the noun that follows the branch name. With a `count`, the commits are the last push's. */
export function forcePush(event: { refName: string | null; beforeOid: string | null; afterOid: string | null }, branch: string, count = 1) {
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
      {count > 1 && ` ${count} times, most recently`}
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
export function eventVerb(event: ConversationEvent, kind: ConversationKind, htmlUrl: string): ReactNode {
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
    case 'archived':
      return 'archived this pull request';
    case 'unarchived':
      return 'unarchived this pull request';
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
