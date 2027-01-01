import {
  isBotLogin,
  isConversationOnly,
  type MockAssignment,
  type MockAuthor,
  type MockCloser,
  type MockComment,
  type MockCommitConversation,
  type MockConversationOnlyItem,
  type MockDetails,
  type MockDetailsReview,
  type MockDetailsReviewRequest,
  type MockDiscussionComment,
  type MockDiscussionConversation,
  type MockEdit,
  type MockIssueConversation,
  type MockIssueFieldChange,
  type MockLinked,
  type MockInbox,
  type MockPullRequestConversation,
  type MockReview,
  type MockReviewComment,
  type MockReviewRequest,
  type MockStackEntry,
  type MockStateEvent,
  type MockTimelineItem,
} from '../data/generate-inbox';
import { authorAssociationOf, repoOfUrl, viewerPermissionOf } from '../data/repo-roles';
import { mockAvatarUrl } from '../data/avatar';

type ConversationItem = MockTimelineItem;

export const PAGE_SIZE = 100;
/** The page size of the pull request timeline and discussion comments, which the app's queries keep small because each item nests its own list. */
export const PARENT_PAGE_SIZE = 30;
export const NESTED_PAGE_SIZE = 50;
/** The windows the `IssueActivityFields` and `DiscussionActivityFields` fragments read: the last 25 timeline items, and the last 10 review comments, discussion comments, and replies. */
export const ACTIVITY_TIMELINE_ITEMS = 25;
export const ACTIVITY_NESTED_ITEMS = 10;
/** The latest reviews the `IssueActivityFields` fragment reads for the replies the timeline leaves out. */
export const ACTIVITY_REVIEWS = 15;
/** The top-level items of each page an `ActivityPages` query reads before a cursor. */
export const ACTIVITY_EARLIER_ITEMS = 50;

const CURSOR_PREFIX = 'cursor:';

export interface Page<T> {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: T[];
}

export function encodeCursor(index: number): string {
  return Buffer.from(`${CURSOR_PREFIX}${index}`).toString('base64');
}

export function decodeCursor(cursor: string | null | undefined): number {
  if (typeof cursor !== 'string') {
    return -1;
  }
  const decoded = Buffer.from(cursor, 'base64').toString('utf8');
  if (!decoded.startsWith(CURSOR_PREFIX)) {
    return -1;
  }
  const index = Number(decoded.slice(CURSOR_PREFIX.length));
  return Number.isInteger(index) && index >= 0 ? index : -1;
}

export function paginate<T, N>(items: readonly T[], after: string | null | undefined, map: (item: T) => N, pageSize = PAGE_SIZE): Page<N> {
  const start = decodeCursor(after) + 1;
  const slice = items.slice(start, start + pageSize);
  const lastIndex = start + slice.length - 1;
  return {
    pageInfo: {
      hasNextPage: start + slice.length < items.length,
      endCursor: slice.length > 0 ? encodeCursor(lastIndex) : null,
    },
    nodes: slice.map(map),
  };
}

/** The `author { __typename login avatarUrl }` that conversations and the state and activity checks select. */
function author(value: MockAuthor): { __typename: 'Bot' | 'User'; login: string; avatarUrl: string } {
  return { __typename: value.isBot ? 'Bot' : 'User', login: value.login, avatarUrl: value.avatarUrl };
}

/** `author` with the `authorAssociation` GitHub reports beside it on posts, comments, and reviews. */
function authored(value: MockAuthor, repo: string) {
  return { author: author(value), authorAssociation: authorAssociationOf(repo, value) };
}

/** The `author { __typename login }` the activity check selects on a comment or review. */
function commenter(value: MockAuthor): { __typename: 'Bot' | 'User'; login: string } {
  return { __typename: value.isBot ? 'Bot' : 'User', login: value.login };
}

const eventTypenames: Record<MockStateEvent['event'], string> = {
  merged: 'MergedEvent',
  closed: 'ClosedEvent',
  reopened: 'ReopenedEvent',
};

/** GitHub's `isMinimized` and `minimizedReason` fields for a comment or review. */
function minimizedFields(comment: MockComment) {
  return { isMinimized: comment.minimized !== undefined, minimizedReason: comment.minimized?.reason ?? null };
}

/** GitHub's `lastEditedAt` and `editor` fields. Both are `null` for text that was never edited. */
function editFields({ edited }: { edited?: MockEdit }) {
  return { lastEditedAt: edited?.at ?? null, editor: edited === undefined ? null : { login: edited.by } };
}

/** The versions of an edited text, newest first, as GitHub's `userContentEdits` gives them. */
export function revisionsShape({ body, author, createdAt, edited }: Pick<MockComment, 'body' | 'author' | 'createdAt' | 'edited'>) {
  if (edited === undefined) {
    return { includesCreatedEdit: false, userContentEdits: null };
  }
  const versions = [
    { editedAt: edited.at, editor: { login: edited.by }, diff: body },
    ...edited.earlier.map((version, index) => ({ editedAt: index === edited.earlier.length - 1 ? createdAt : version.at, editor: { login: author.login }, diff: version.body })),
  ];
  return { includesCreatedEdit: true, userContentEdits: { totalCount: versions.length, nodes: versions } };
}

function commentNode(comment: MockComment, repo: string) {
  return {
    __typename: 'IssueComment',
    id: comment.id,
    bodyHTML: comment.bodyHtml,
    ...minimizedFields(comment),
    ...editFields(comment),
    createdAt: comment.createdAt,
    ...authored(comment.author, repo),
  };
}

function reviewCommentNode(comment: MockReviewComment, repo: string) {
  return {
    id: comment.id,
    state: 'SUBMITTED',
    bodyHTML: comment.bodyHtml,
    ...minimizedFields(comment),
    ...editFields(comment),
    ...authored(comment.author, repo),
    path: comment.path,
    diffHunk: comment.diffHunk,
    replyTo: comment.replyTo === undefined ? null : { id: comment.replyTo },
    createdAt: comment.createdAt,
  };
}

/** A review as the timeline returns it. GitHub puts each reply in a review of its own and leaves that review out of the timeline, so only `PullRequestReviewThreads` has the replies. */
function reviewNode(review: MockReview, repo: string) {
  return {
    __typename: 'PullRequestReview',
    id: review.id,
    state: review.dismissed === true ? 'DISMISSED' : review.state,
    bodyHTML: review.bodyHtml,
    ...minimizedFields(review),
    ...editFields(review),
    createdAt: review.createdAt,
    ...authored(review.author, repo),
    onBehalfOf: { nodes: (review.onBehalfOf ?? []).map((combinedSlug) => ({ id: `T_${combinedSlug}`, combinedSlug })) },
    comments: {
      nodes: review.comments
        .filter((comment) => comment.replyTo === undefined)
        .slice(0, NESTED_PAGE_SIZE)
        .map((comment) => reviewCommentNode(comment, repo)),
    },
  };
}

function eventNode(event: MockStateEvent) {
  return {
    __typename: eventTypenames[event.event],
    id: event.id,
    createdAt: event.createdAt,
    actor: event.actor === null ? null : actorNode(event.actor),
    ...(event.event === 'closed'
      ? {
          stateReason: event.stateReason,
          closer: event.closer === undefined ? null : closerNode(event.closer),
          ...(event.duplicateOf === undefined ? {} : { duplicateOf: linkedNode(event.duplicateOf) }),
        }
      : {}),
    ...(event.event === 'merged'
      ? {
          mergeCommit: event.mergeCommit === undefined ? null : { abbreviatedOid: event.mergeCommit.abbreviatedOid, messageHeadline: event.mergeCommit.headline, url: event.mergeCommit.htmlUrl },
          mergeRefName: event.mergeRefName,
        }
      : {}),
  };
}

function actorNode(login: string) {
  return { __typename: isBotLogin(login) ? 'Bot' : 'User', login, avatarUrl: mockAvatarUrl(login) };
}

function closerNode(closer: MockCloser) {
  return closer.kind === 'commit' ? { __typename: 'Commit', abbreviatedOid: closer.abbreviatedOid, messageHeadline: closer.headline, url: closer.htmlUrl, repository: { nameWithOwner: closer.nameWithOwner } } : linkedNode(closer.linked);
}

/** The requested reviewer as `IssueActivityFields` reads it: a user's login, or a team's `combinedSlug` (`org/slug`). */
function activityReviewerNode(reviewer: MockReviewRequest['reviewer']) {
  return reviewer.kind === 'user' ? { __typename: 'User', login: reviewer.login } : { __typename: 'Team', combinedSlug: reviewer.slug };
}

/** The requested reviewer as `PullRequestConversation` reads it: a user's login, or a team's `combinedSlug` (`org/slug`). */
function conversationReviewerNode(reviewer: MockReviewRequest['reviewer']) {
  return reviewer.kind === 'user' ? { __typename: 'User', login: reviewer.login } : { __typename: 'Team', combinedSlug: reviewer.slug };
}

function reviewRequestedNode(item: MockReviewRequest) {
  return { __typename: 'ReviewRequestedEvent', id: item.id, createdAt: item.createdAt, actor: actorNode(item.actor), requestedReviewer: conversationReviewerNode(item.reviewer) };
}

function assignedNode(item: MockAssignment) {
  return { __typename: 'AssignedEvent', id: item.id, createdAt: item.createdAt, actor: actorNode(item.actor), assignee: { __typename: 'User', login: item.assignee } };
}

/** A mock conversation's node id. Mock conversations have none of their own, and their URL is unique. */
export function nodeId(conversation: { htmlUrl: string }): string {
  return `NODE_${conversation.htmlUrl}`;
}

function linkedNode(linked: MockLinked) {
  return {
    __typename: linked.kind === 'issue' ? 'Issue' : 'PullRequest',
    id: nodeId(linked),
    number: linked.number,
    title: linked.title,
    url: linked.htmlUrl,
    repository: { nameWithOwner: linked.nameWithOwner },
  };
}

/** The state of a cross-reference's source, under the names the query gives it. */
function referenceState({ kind, state, stateReason }: MockLinked) {
  return kind === 'issue' ? { issueState: state ?? 'OPEN', stateReason: stateReason ?? null } : { pullRequestState: state ?? 'OPEN' };
}

function fieldNode(item: MockIssueFieldChange) {
  return { __typename: item.fieldKind, name: item.fieldName };
}

/** A field's value as GitHub serves it: select fields as a list of options, the others as a plain string. `null` is no value. */
function fieldValue(item: MockIssueFieldChange, from: 'value' | 'previousValue', valueKey: string, optionsKey: string) {
  const value = item[from];
  if (item.fieldKind === 'IssueFieldSingleSelect' || item.fieldKind === 'IssueFieldMultiSelect') {
    return { [optionsKey]: value === null ? null : value.split(', ').map((name) => ({ name })) };
  }
  return { [valueKey]: value };
}

/** `own` is the node id and GraphQL type of the conversation the timeline belongs to, the subject side of a link or duplicate event. */
interface OwnConversation {
  id: string;
  typename: 'Issue' | 'PullRequest';
  repo: string;
}

const AUTO_MERGE_TYPENAMES = { 'auto-merge-enabled': 'AutoMergeEnabledEvent', 'auto-squash-enabled': 'AutoSquashEnabledEvent', 'auto-rebase-enabled': 'AutoRebaseEnabledEvent' } as const;

function conversationOnlyNode(item: MockConversationOnlyItem, own: OwnConversation) {
  const actor = 'actor' in item ? actorNode(item.actor) : null;
  switch (item.type) {
    case 'commit':
      return {
        __typename: 'PullRequestCommit',
        id: item.id,
        commit: {
          abbreviatedOid: item.abbreviatedOid,
          messageHeadline: item.headline,
          url: item.htmlUrl,
          committedDate: item.createdAt,
          statusCheckRollup: item.checkState === undefined ? null : { state: item.checkState },
          author: { name: item.authorName, user: item.author === null ? null : author(item.author) },
        },
      };
    case 'force-pushed':
      return { __typename: 'HeadRefForcePushedEvent', id: item.id, createdAt: item.createdAt, actor, ref: { name: item.refName }, beforeCommit: { abbreviatedOid: item.beforeOid }, afterCommit: { abbreviatedOid: item.afterOid } };
    case 'ready-for-review':
      return { __typename: 'ReadyForReviewEvent', id: item.id, createdAt: item.createdAt, actor };
    case 'converted-to-draft':
      return { __typename: 'ConvertToDraftEvent', id: item.id, createdAt: item.createdAt, actor };
    case 'labeled':
    case 'unlabeled':
      return { __typename: item.type === 'labeled' ? 'LabeledEvent' : 'UnlabeledEvent', id: item.id, createdAt: item.createdAt, actor, label: labelNode(item.label) };
    case 'milestoned':
    case 'demilestoned':
      return { __typename: item.type === 'milestoned' ? 'MilestonedEvent' : 'DemilestonedEvent', id: item.id, createdAt: item.createdAt, actor, milestoneTitle: item.title };
    case 'renamed-title':
      return { __typename: 'RenamedTitleEvent', id: item.id, createdAt: item.createdAt, actor, previousTitle: item.previousTitle, currentTitle: item.currentTitle };
    case 'base-ref-changed':
      return { __typename: 'BaseRefChangedEvent', id: item.id, createdAt: item.createdAt, actor, previousRefName: item.previousRef, currentRefName: item.currentRef };
    case 'unassigned':
      return { __typename: 'UnassignedEvent', id: item.id, createdAt: item.createdAt, actor, assignee: { __typename: 'User', login: item.assignee } };
    case 'review-request-removed':
      return { __typename: 'ReviewRequestRemovedEvent', id: item.id, createdAt: item.createdAt, actor, requestedReviewer: conversationReviewerNode(item.reviewer) };
    case 'review-dismissed':
      return {
        __typename: 'ReviewDismissedEvent',
        id: item.id,
        createdAt: item.createdAt,
        actor,
        dismissalMessage: item.message,
        previousReviewState: item.previousReviewState,
        pullRequestCommit: item.staleCommit === null ? null : { commit: { abbreviatedOid: item.staleCommit.abbreviatedOid, messageHeadline: item.staleCommit.headline, url: item.staleCommit.htmlUrl } },
        review: { id: item.reviewId, url: item.reviewUrl, author: { login: item.reviewAuthor } },
      };
    case 'cross-referenced':
      return {
        __typename: 'CrossReferencedEvent',
        id: item.id,
        createdAt: item.createdAt,
        actor,
        isCrossRepository: item.isCrossRepository,
        willCloseTarget: item.willCloseTarget,
        source: { ...linkedNode(item.source), ...referenceState(item.source) },
      };
    case 'referenced':
      return {
        __typename: 'ReferencedEvent',
        id: item.id,
        createdAt: item.createdAt,
        actor,
        isCrossRepository: item.isCrossRepository,
        commitRepository: { nameWithOwner: item.nameWithOwner },
        referencedCommit: { abbreviatedOid: item.abbreviatedOid, messageHeadline: item.headline, url: item.htmlUrl, author: { name: item.authorName, user: item.author === null ? null : author(item.author) } },
      };
    case 'head-ref-deleted':
      return { __typename: 'HeadRefDeletedEvent', id: item.id, createdAt: item.createdAt, actor, headRefName: item.refName };
    case 'head-ref-restored':
      return { __typename: 'HeadRefRestoredEvent', id: item.id, createdAt: item.createdAt, actor, pullRequest: { headRefName: item.refName } };
    case 'locked':
      return { __typename: 'LockedEvent', id: item.id, createdAt: item.createdAt, actor, lockReason: item.lockReason };
    case 'unlocked':
      return { __typename: 'UnlockedEvent', id: item.id, createdAt: item.createdAt, actor };
    case 'archived':
      return { __typename: 'ArchivedEvent', id: item.id, createdAt: item.createdAt, actor };
    case 'unarchived':
      return { __typename: 'UnarchivedEvent', id: item.id, createdAt: item.createdAt, actor };
    case 'auto-merge-enabled':
    case 'auto-squash-enabled':
    case 'auto-rebase-enabled':
      return { __typename: AUTO_MERGE_TYPENAMES[item.type], id: item.id, createdAt: item.createdAt, actor, enabler: actor };
    case 'auto-merge-disabled':
      return { __typename: 'AutoMergeDisabledEvent', id: item.id, createdAt: item.createdAt, actor, disabler: actor, reason: item.reason };
    case 'blocked-by-added':
      return { __typename: 'BlockedByAddedEvent', id: item.id, createdAt: item.createdAt, actor, blockingIssue: linkedNode(item.related) };
    case 'blocked-by-removed':
      return { __typename: 'BlockedByRemovedEvent', id: item.id, createdAt: item.createdAt, actor, blockingIssue: linkedNode(item.related) };
    case 'blocking-added':
      return { __typename: 'BlockingAddedEvent', id: item.id, createdAt: item.createdAt, actor, blockedIssue: linkedNode(item.related) };
    case 'blocking-removed':
      return { __typename: 'BlockingRemovedEvent', id: item.id, createdAt: item.createdAt, actor, blockedIssue: linkedNode(item.related) };
    case 'converted-to-discussion':
      return { __typename: 'ConvertedToDiscussionEvent', id: item.id, createdAt: item.createdAt, actor, discussion: { number: item.discussionNumber, title: item.title, url: item.url } };
    case 'comment-deleted':
      return { __typename: 'CommentDeletedEvent', id: item.id, createdAt: item.createdAt, actor, deletedCommentAuthor: { login: item.author } };
    case 'user-blocked':
      return { __typename: 'UserBlockedEvent', id: item.id, createdAt: item.createdAt, actor, blockDuration: item.duration, blockedUser: { login: item.user } };
    case 'deployed':
      return { __typename: 'DeployedEvent', id: item.id, createdAt: item.createdAt, actor, deployment: { environment: item.environment } };
    case 'deployment-environment-changed':
      return { __typename: 'DeploymentEnvironmentChangedEvent', id: item.id, createdAt: item.createdAt, actor, deploymentStatus: { environment: item.environment } };
    case 'comment-pinned':
      return { __typename: 'IssueCommentPinnedEvent', id: item.id, createdAt: item.createdAt, actor, issueComment: { url: item.url } };
    case 'comment-unpinned':
      return { __typename: 'IssueCommentUnpinnedEvent', id: item.id, createdAt: item.createdAt, actor, issueComment: { url: item.url } };
    case 'added-to-merge-queue':
      return { __typename: 'AddedToMergeQueueEvent', id: item.id, createdAt: item.createdAt, actor, enqueuer: actor };
    case 'removed-from-merge-queue':
      return { __typename: 'RemovedFromMergeQueueEvent', id: item.id, createdAt: item.createdAt, actor, reason: item.reason };
    case 'added-to-stack':
      return { __typename: 'AddedToStackEvent', id: item.id, createdAt: item.createdAt, actor, stackNumber: item.stackNumber };
    case 'removed-from-stack':
      return { __typename: 'RemovedFromStackEvent', id: item.id, createdAt: item.createdAt, actor, stackNumber: item.stackNumber };
    case 'base-ref-deleted':
      return { __typename: 'BaseRefDeletedEvent', id: item.id, createdAt: item.createdAt, actor, baseRefName: item.refName };
    case 'base-ref-force-pushed':
      return { __typename: 'BaseRefForcePushedEvent', id: item.id, createdAt: item.createdAt, actor, ref: { name: item.refName }, beforeCommit: { abbreviatedOid: item.beforeOid }, afterCommit: { abbreviatedOid: item.afterOid } };
    case 'automatic-base-change-succeeded':
      return { __typename: 'AutomaticBaseChangeSucceededEvent', id: item.id, createdAt: item.createdAt, actor, oldBase: item.oldBase, newBase: item.newBase };
    case 'automatic-base-change-failed':
      return { __typename: 'AutomaticBaseChangeFailedEvent', id: item.id, createdAt: item.createdAt, actor, oldBase: item.oldBase, newBase: item.newBase };
    case 'transferred':
      return { __typename: 'TransferredEvent', id: item.id, createdAt: item.createdAt, actor, fromRepository: item.fromRepository === null ? null : { nameWithOwner: item.fromRepository } };
    case 'marked-as-duplicate':
    case 'unmarked-as-duplicate': {
      const self = { __typename: own.typename, id: own.id };
      return {
        __typename: item.type === 'marked-as-duplicate' ? 'MarkedAsDuplicateEvent' : 'UnmarkedAsDuplicateEvent',
        id: item.id,
        createdAt: item.createdAt,
        actor,
        isCrossRepository: item.isCrossRepository,
        duplicate: item.side === 'duplicate' ? self : linkedNode(item.other),
        canonical: item.side === 'duplicate' ? linkedNode(item.other) : self,
      };
    }
    case 'added-to-project':
      return { __typename: 'AddedToProjectV2Event', id: item.id, createdAt: item.createdAt, actor, project: { title: item.projectTitle, url: item.projectUrl } };
    case 'removed-from-project':
      return { __typename: 'RemovedFromProjectV2Event', id: item.id, createdAt: item.createdAt, actor, project: { title: item.projectTitle, url: item.projectUrl } };
    case 'converted-from-draft':
      return { __typename: 'ConvertedFromDraftEvent', id: item.id, createdAt: item.createdAt, actor, project: { title: item.projectTitle, url: item.projectUrl } };
    case 'project-status-changed':
      return { __typename: 'ProjectV2ItemStatusChangedEvent', id: item.id, createdAt: item.createdAt, actor, project: { title: item.projectTitle, url: item.projectUrl }, previousStatus: item.previousStatus, status: item.status };
    case 'parent-issue-added':
      return { __typename: 'ParentIssueAddedEvent', id: item.id, createdAt: item.createdAt, actor, parent: linkedNode(item.related) };
    case 'parent-issue-removed':
      return { __typename: 'ParentIssueRemovedEvent', id: item.id, createdAt: item.createdAt, actor, parent: linkedNode(item.related) };
    case 'sub-issue-added':
      return { __typename: 'SubIssueAddedEvent', id: item.id, createdAt: item.createdAt, actor, subIssue: linkedNode(item.related) };
    case 'sub-issue-removed':
      return { __typename: 'SubIssueRemovedEvent', id: item.id, createdAt: item.createdAt, actor, subIssue: linkedNode(item.related) };
    case 'issue-type-added':
      return { __typename: 'IssueTypeAddedEvent', id: item.id, createdAt: item.createdAt, actor, issueType: { name: item.issueType } };
    case 'issue-type-removed':
      return { __typename: 'IssueTypeRemovedEvent', id: item.id, createdAt: item.createdAt, actor, issueType: { name: item.issueType } };
    case 'issue-type-changed':
      return { __typename: 'IssueTypeChangedEvent', id: item.id, createdAt: item.createdAt, actor, issueType: { name: item.issueType }, prevIssueType: item.previousIssueType === null ? null : { name: item.previousIssueType } };
    case 'issue-field-added':
      return { __typename: 'IssueFieldAddedEvent', id: item.id, createdAt: item.createdAt, actor, issueField: fieldNode(item), ...fieldValue(item, 'value', 'value', 'options') };
    case 'issue-field-changed':
      return {
        __typename: 'IssueFieldChangedEvent',
        id: item.id,
        createdAt: item.createdAt,
        actor,
        issueField: fieldNode(item),
        ...fieldValue(item, 'previousValue', 'previousValue', 'previousOptions'),
        ...fieldValue(item, 'value', 'newValue', 'newOptions'),
      };
    case 'issue-field-removed':
      return { __typename: 'IssueFieldRemovedEvent', id: item.id, createdAt: item.createdAt, actor, issueField: fieldNode(item), ...fieldValue(item, 'previousValue', 'value', 'options') };
    case 'pinned':
      return { __typename: 'PinnedEvent', id: item.id, createdAt: item.createdAt, actor };
    case 'unpinned':
      return { __typename: 'UnpinnedEvent', id: item.id, createdAt: item.createdAt, actor };
    case 'connected':
    case 'disconnected':
      return {
        __typename: item.type === 'connected' ? 'ConnectedEvent' : 'DisconnectedEvent',
        id: item.id,
        createdAt: item.createdAt,
        actor,
        isCrossRepository: false,
        source: linkedNode(item.linked),
        subject: { __typename: 'PullRequest', id: own.id },
      };
  }
}

function timelineNode(item: ConversationItem, own: OwnConversation) {
  if (isConversationOnly(item)) {
    return conversationOnlyNode(item, own);
  }
  switch (item.type) {
    case 'comment':
      return commentNode(item, own.repo);
    case 'review':
      return reviewNode(item, own.repo);
    case 'event':
      return eventNode(item);
    case 'review-requested':
      return reviewRequestedNode(item);
    case 'assigned':
      return assignedNode(item);
  }
}

const issueEvents: readonly MockStateEvent['event'][] = ['closed', 'reopened'];
const pullRequestEvents: readonly MockStateEvent['event'][] = ['merged', 'closed', 'reopened'];

/** The timeline item types the `IssueConversation` and `PullRequestConversation` queries ask for. */
function filterTimeline(timeline: readonly MockTimelineItem[], events: readonly MockStateEvent['event'][], pullRequest: boolean, includeProjectEvents: boolean): ConversationItem[] {
  return timeline.filter((item) => {
    switch (item.type) {
      case 'comment':
      case 'assigned':
        return true;
      case 'review':
      case 'review-requested':
        return pullRequest;
      case 'event':
        return events.includes(item.event);
      case 'connected':
      case 'disconnected':
      case 'cross-referenced':
      case 'referenced':
      case 'labeled':
      case 'unlabeled':
      case 'milestoned':
      case 'demilestoned':
      case 'renamed-title':
      case 'unassigned':
      case 'locked':
      case 'unlocked':
        return true;
      case 'marked-as-duplicate':
      case 'unmarked-as-duplicate':
        return true;
      case 'added-to-project':
      case 'removed-from-project':
      case 'project-status-changed':
        return includeProjectEvents;
      case 'parent-issue-added':
      case 'parent-issue-removed':
      case 'sub-issue-added':
      case 'sub-issue-removed':
      case 'issue-type-added':
      case 'issue-type-removed':
      case 'issue-type-changed':
      case 'issue-field-added':
      case 'issue-field-changed':
      case 'issue-field-removed':
        return !pullRequest;
      case 'comment-deleted':
      case 'user-blocked':
      case 'comment-pinned':
      case 'comment-unpinned':
        return true;
      case 'archived':
      case 'unarchived':
      case 'deployed':
      case 'deployment-environment-changed':
        return pullRequest;
      case 'blocked-by-added':
      case 'blocked-by-removed':
      case 'blocking-added':
      case 'blocking-removed':
      case 'converted-to-discussion':
        return !pullRequest;
      case 'added-to-merge-queue':
      case 'removed-from-merge-queue':
      case 'added-to-stack':
      case 'removed-from-stack':
      case 'base-ref-deleted':
      case 'base-ref-force-pushed':
      case 'automatic-base-change-succeeded':
      case 'automatic-base-change-failed':
        return pullRequest;
      case 'transferred':
      case 'pinned':
      case 'unpinned':
        return !pullRequest;
      case 'converted-from-draft':
        return !pullRequest && includeProjectEvents;
      case 'commit':
      case 'force-pushed':
      case 'ready-for-review':
      case 'converted-to-draft':
      case 'base-ref-changed':
      case 'head-ref-deleted':
      case 'head-ref-restored':
      case 'auto-merge-enabled':
      case 'auto-squash-enabled':
      case 'auto-rebase-enabled':
      case 'auto-merge-disabled':
      case 'review-request-removed':
      case 'review-dismissed':
        return pullRequest;
    }
  });
}

function projectEventCount(timeline: readonly MockTimelineItem[], pullRequest: boolean): number {
  return timeline.filter((item) => {
    switch (item.type) {
      case 'added-to-project':
      case 'removed-from-project':
      case 'project-status-changed':
        return true;
      case 'converted-from-draft':
        return !pullRequest;
      default:
        return false;
    }
  }).length;
}

/** `status` of an issue. */
function issueStatusShape({ status }: MockIssueConversation) {
  return status && { name: status };
}

export function issueShape(issue: MockIssueConversation, after: string | null | undefined, includeProjectEvents = false, includeProjectEventCount = false) {
  return {
    id: nodeId(issue),
    title: issue.title,
    number: issue.number,
    state: issue.state,
    stateReason: issue.stateReason,
    status: issueStatusShape(issue),
    url: issue.htmlUrl,
    bodyHTML: issue.bodyHtml,
    ...editFields(issue),
    createdAt: issue.createdAt,
    ...authored(issue.author, repoOfUrl(issue.htmlUrl)),
    labels: labelsShape(issue),
    timelineItems: paginate(filterTimeline(issue.timeline, issueEvents, false, includeProjectEvents), after, (item) => timelineNode(item, { id: nodeId(issue), typename: 'Issue', repo: repoOfUrl(issue.htmlUrl) })),
    ...(includeProjectEventCount ? { projectEvents: { filteredCount: projectEventCount(issue.timeline, false) } } : {}),
  };
}

function headRefShape({ headRef }: MockPullRequestConversation) {
  if (headRef === null) {
    return null;
  }
  return {
    id: headRef.id,
    name: headRef.name,
    target: { oid: headRef.target.oid },
    refUpdateRule: headRef.refUpdateRule && { allowsDeletions: headRef.refUpdateRule.allowsDeletions },
    rules: { nodes: headRef.rules.map((type) => ({ type })) },
  };
}

/** The head branch fields the activity, state, and branch fragments read, which decide whether the branch can be deleted. */
function headBranchShape(pullRequest: MockPullRequestConversation) {
  return {
    headRefOid: pullRequest.headRefOid,
    headRef: headRefShape(pullRequest),
    headRepository: { viewerPermission: pullRequest.headRepository.viewerPermission, defaultBranchRef: { name: pullRequest.headRepository.defaultBranchRef.name } },
  };
}

export function pullRequestShape(pullRequest: MockPullRequestConversation, after: string | null | undefined, includeProjectEvents = false, includeProjectEventCount = false) {
  return {
    id: nodeId(pullRequest),
    title: pullRequest.title,
    number: pullRequest.number,
    state: pullRequest.state,
    isDraft: pullRequest.isDraft,
    merged: pullRequest.merged,
    url: pullRequest.htmlUrl,
    bodyHTML: pullRequest.bodyHtml,
    ...editFields({}),
    createdAt: pullRequest.createdAt,
    ...authored(pullRequest.author, repoOfUrl(pullRequest.htmlUrl)),
    labels: labelsShape(pullRequest),
    headRefName: pullRequest.headRefName,
    headRefOid: pullRequest.headRefOid,
    headRef: headRefShape(pullRequest),
    headRepository: {
      nameWithOwner: pullRequest.headRepository.nameWithOwner,
      viewerPermission: pullRequest.headRepository.viewerPermission,
      defaultBranchRef: { name: pullRequest.headRepository.defaultBranchRef.name },
    },
    timelineItems: paginate(
      filterTimeline(pullRequest.timeline, pullRequestEvents, true, includeProjectEvents),
      after,
      (item) => timelineNode(item, { id: nodeId(pullRequest), typename: 'PullRequest', repo: repoOfUrl(pullRequest.htmlUrl) }),
      PARENT_PAGE_SIZE
    ),
    // On a pull request, GitHub's `totalCount` ignores `itemTypes`.
    ...(includeProjectEventCount ? { projectEvents: { totalCount: pullRequest.timeline.length, filteredCount: projectEventCount(pullRequest.timeline, true) } } : {}),
  };
}

/** What `PullRequestReviewThreads` reads: each thread's first comment, then its replies. */
export function pullRequestReviewThreadsShape(pullRequest: MockPullRequestConversation, after: string | null | undefined) {
  const repo = repoOfUrl(pullRequest.htmlUrl);
  const comments = pullRequest.timeline.flatMap((item) => (item.type === 'review' ? item.comments : []));
  const starters = comments.filter((comment) => comment.replyTo === undefined);
  return {
    reviewThreads: paginate(
      starters,
      after,
      (starter) => ({
        comments: {
          nodes: [starter, ...comments.filter((comment) => comment.replyTo === starter.id)].slice(0, NESTED_PAGE_SIZE).map((comment) => reviewCommentNode(comment, repo)),
        },
      }),
      PARENT_PAGE_SIZE
    ),
  };
}

/** What `PullRequestHead` reads from a pull request: its state and head branch, without the timeline. */
export function pullRequestHeadShape(pullRequest: MockPullRequestConversation) {
  return {
    url: pullRequest.htmlUrl,
    state: pullRequest.state,
    merged: pullRequest.merged,
    headRefOid: pullRequest.headRefOid,
    headRef: headRefShape(pullRequest),
    headRepository: { viewerPermission: pullRequest.headRepository.viewerPermission, defaultBranchRef: { name: pullRequest.headRepository.defaultBranchRef.name } },
  };
}

/** The checks page size of the `PullRequestChecks` query. */
const CHECKS_PAGE_SIZE = 100;

function baseRefShape(requiredChecks: readonly string[] = []) {
  const required = requiredChecks.map((context) => ({ context }));
  return { refUpdateRule: null, rules: { nodes: required.length === 0 ? [] : [{ parameters: { requiredStatusChecks: required } }] } };
}

const autoMergeShape = (on: boolean | undefined) => (on === true ? { enabledAt: '2026-01-01T00:00:00Z' } : null);

/** The pull request's stack, with its own entry read from its conversation, or `null` when it is in none. */
function stackShape(pullRequest: MockPullRequestConversation) {
  const { stack, number, title, state, isDraft, headRefName, requiredChecks, autoMerge } = pullRequest;
  if (!stack) {
    return null;
  }
  const current: MockStackEntry = { number, title, state, isDraft, headRefName, checkState: pullRequest.checks?.state ?? null, requiredChecks, autoMerge };
  const nodes = [...stack.below, current, ...stack.above].map(({ checkState, requiredChecks: required, autoMerge: covered, ...entry }, index) => ({
    position: index + 1,
    pullRequest: { ...entry, autoMergeRequest: autoMergeShape(covered), statusCheckRollup: checkState === null ? null : { state: checkState }, baseRef: baseRefShape(required) },
  }));
  return { number: stack.number, baseRefName: stack.baseRefName, entries: { nodes } };
}

/** What `PullRequestChecks` reads from a pull request: its state, whether it conflicts, its head commit, whether auto-merge is on, the checks its base branch requires, its stack, and the status check rollup, which is `null` when the head commit has no checks. */
export function pullRequestChecksShape(pullRequest: MockPullRequestConversation) {
  const { checks } = pullRequest;
  const baseRef = baseRefShape(pullRequest.requiredChecks);
  const mergeState = {
    state: pullRequest.state,
    mergeable: pullRequest.mergeConflicts === true ? 'CONFLICTING' : 'MERGEABLE',
    headRefOid: pullRequest.headRefOid,
    autoMergeRequest: autoMergeShape(pullRequest.autoMerge),
    baseRef,
    stack: stackShape(pullRequest),
  };
  if (!checks) {
    return { ...mergeState, statusCheckRollup: null };
  }
  const nodes = checks.contexts.slice(0, CHECKS_PAGE_SIZE).map((context) => {
    if (context.__typename === 'StatusContext') {
      return context;
    }
    const { workflow, appName, ...run } = context;
    return { ...run, checkSuite: { workflowRun: workflow === null ? null : { event: workflow.event, workflow: { name: workflow.name } }, app: { name: appName } } };
  });
  return { ...mergeState, statusCheckRollup: { state: checks.state, contexts: { totalCount: checks.contexts.length, nodes } } };
}

function discussionCommentNode(comment: MockDiscussionComment, repo: string) {
  return {
    id: comment.id,
    bodyHTML: comment.bodyHtml,
    ...minimizedFields(comment),
    ...editFields(comment),
    createdAt: comment.createdAt,
    ...authored(comment.author, repo),
    replies: {
      nodes: comment.replies.slice(0, NESTED_PAGE_SIZE).map((reply) => ({
        id: reply.id,
        bodyHTML: reply.bodyHtml,
        ...minimizedFields(reply),
        ...editFields(reply),
        createdAt: reply.createdAt,
        ...authored(reply.author, repo),
      })),
    },
  };
}

export function discussionShape(discussion: MockDiscussionConversation, after: string | null | undefined) {
  return {
    id: nodeId(discussion),
    title: discussion.title,
    number: discussion.number,
    url: discussion.htmlUrl,
    bodyHTML: discussion.bodyHtml,
    ...editFields({}),
    createdAt: discussion.createdAt,
    closed: discussion.closed,
    ...authored(discussion.author, repoOfUrl(discussion.htmlUrl)),
    labels: { nodes: (discussion.labels ?? []).map(labelNode) },
    comments: paginate(discussion.comments, after, (comment) => discussionCommentNode(comment, repoOfUrl(discussion.htmlUrl)), PARENT_PAGE_SIZE),
  };
}

export function discussionSearchNode(discussion: MockDiscussionConversation) {
  return { __typename: 'Discussion', number: discussion.number, title: discussion.title, updatedAt: discussion.updatedAt };
}

export function commitShape(commit: MockCommitConversation) {
  return {
    __typename: 'Commit',
    messageHeadline: commit.messageHeadline,
    messageBodyHTML: commit.messageBodyHtml,
    url: commit.htmlUrl,
    author: { user: author(commit.author) },
    committedDate: commit.committedDate,
    comments: {
      nodes: commit.comments.slice(0, PAGE_SIZE).map((comment) => ({
        bodyHTML: comment.bodyHtml,
        ...minimizedFields(comment),
        ...editFields(comment),
        ...authored(comment.author, repoOfUrl(commit.htmlUrl)),
        createdAt: comment.createdAt,
      })),
    },
  };
}

/** The repository and number of the conversation an activity shape describes, which its comment URLs name. */
export interface ActivityRef {
  owner: string;
  name: string;
  number: number;
}

/** A mock id that is already numeric is kept. Any other id gets a numeric suffix from `position`, the item's place in the fixture. */
function numericId(id: string, position: number): string {
  return /^\d+$/.test(id) ? id : String(position + 1);
}

/** A nested item's position within its parent's, kept apart from every top-level position so a reply and its parent never share a suffix. */
function nestedPosition(parentPosition: number, index: number): number {
  return (parentPosition + 1) * 1000 + index;
}

function baseUrl(ref: ActivityRef, segment: string): string {
  return `https://github.com/${ref.owner}/${ref.name}/${segment}/${ref.number}`;
}

function bodyAndTime(item: { id: string; body: string; createdAt: string; author: MockAuthor }, repo: string) {
  return { id: item.id, body: item.body, createdAt: item.createdAt, author: commenter(item.author), authorAssociation: authorAssociationOf(repo, item.author) };
}

function activityReviewCommentNode(comment: MockReviewComment, position: number, index: number, pageUrl: string) {
  return { ...bodyAndTime(comment, repoOfUrl(pageUrl)), url: `${pageUrl}#discussion_r${numericId(comment.id, nestedPosition(position, index))}` };
}

function activityNode(item: Exclude<MockTimelineItem, MockConversationOnlyItem>, position: number, pageUrl: string) {
  const repo = repoOfUrl(pageUrl);
  switch (item.type) {
    case 'comment':
      return { __typename: 'IssueComment', ...bodyAndTime(item, repo), url: `${pageUrl}#issuecomment-${numericId(item.id, position)}` };
    case 'review':
      return {
        __typename: 'PullRequestReview',
        ...bodyAndTime(item, repo),
        state: item.dismissed === true ? 'DISMISSED' : item.state,
        url: `${pageUrl}#pullrequestreview-${numericId(item.id, position)}`,
        comments: {
          nodes: item.comments
            .map((comment, index) => ({ comment, node: activityReviewCommentNode(comment, position, index, pageUrl) }))
            .filter(({ comment }) => comment.replyTo === undefined)
            .map(({ node }) => node)
            .slice(-ACTIVITY_NESTED_ITEMS),
        },
      };
    case 'review-requested':
      return { __typename: 'ReviewRequestedEvent', id: item.id, createdAt: item.createdAt, actor: { login: item.actor }, requestedReviewer: activityReviewerNode(item.reviewer) };
    case 'assigned':
      return { __typename: 'AssignedEvent', id: item.id, createdAt: item.createdAt, actor: { login: item.actor }, assignee: { __typename: 'User', login: item.assignee } };
    case 'event':
      return { __typename: eventTypenames[item.event], id: item.id, createdAt: item.createdAt, actor: item.actor === null ? null : { login: item.actor } };
  }
}

function isActivityItem(item: Exclude<MockTimelineItem, MockConversationOnlyItem>, pullRequest: boolean): boolean {
  switch (item.type) {
    case 'comment':
    case 'assigned':
      return true;
    case 'review':
    case 'review-requested':
      return pullRequest;
    case 'event':
      // An issue's timeline has no merge event.
      return pullRequest || item.event !== 'merged';
  }
}

const BEFORE_PREFIX = 'before:';

/** The last `size` items before the `before` cursor, or the last `size` items when it is absent, as a backward page. A cursor is the index of the page's first item. */
function lastPage<T>(items: T[], size: number, before?: string) {
  const end = before === undefined ? items.length : Number(before.slice(BEFORE_PREFIX.length));
  const start = Math.max(0, end - size);
  return {
    pageInfo: { hasPreviousPage: start > 0, startCursor: `${BEFORE_PREFIX}${start}` },
    nodes: items.slice(start, end),
  };
}

/** The timeline items the activity query can see, each with its position among them, so conversation-only items never shift a URL. */
function activityItems(conversation: MockIssueConversation | MockPullRequestConversation) {
  return conversation.timeline.filter((item): item is Exclude<MockTimelineItem, MockConversationOnlyItem> => !isConversationOnly(item)).map((item, position) => ({ item, position }));
}

/** The timeline items the activity query reads, as nodes. */
function activityNodes(conversation: MockIssueConversation | MockPullRequestConversation, ref: ActivityRef) {
  const pullRequest = conversation.kind === 'pullRequest';
  const pageUrl = baseUrl(ref, pullRequest ? 'pull' : 'issues');
  return activityItems(conversation)
    .filter(({ item }) => isActivityItem(item, pullRequest))
    .map(({ item, position }) => activityNode(item, position, pageUrl));
}

/** `reviews` as `IssueActivityFields` reads it, oldest first: the timeline's reviews, and a review of its own for each reply, which GitHub leaves out of the timeline. */
function activityReviews(pullRequest: MockPullRequestConversation, ref: ActivityRef) {
  const pageUrl = baseUrl(ref, 'pull');
  const reviews = activityItems(pullRequest).flatMap(({ item, position }) => {
    if (item.type !== 'review') {
      return [];
    }
    const comments = item.comments.map((comment, index) => ({
      createdAt: comment.createdAt,
      replyTo: comment.replyTo === undefined ? null : { id: comment.replyTo },
      node: activityReviewCommentNode(comment, position, index, pageUrl),
    }));
    const review = {
      id: item.id,
      createdAt: item.createdAt,
      state: item.dismissed === true ? 'DISMISSED' : item.state,
      body: item.body,
      comments: comments.filter((comment) => comment.replyTo === null),
    };
    const replies = comments.filter((comment) => comment.replyTo !== null).map((reply) => ({ id: `PRR_${reply.node.id}`, createdAt: reply.createdAt, state: 'COMMENTED', body: '', comments: [reply] }));
    return [review, ...replies];
  });
  return {
    nodes: reviews
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
      .slice(-ACTIVITY_REVIEWS)
      .map(({ id, state, body, comments }) => ({ id, state, body, comments: { nodes: comments.slice(-ACTIVITY_NESTED_ITEMS).map(({ node, replyTo }) => ({ ...node, replyTo })) } })),
  };
}

/** The newest commit as `IssueActivityFields` reads it: the last commit in the timeline, or the pull request's opening when the fixture has none. */
function headCommitShape(pullRequest: MockPullRequestConversation) {
  const commit = pullRequest.timeline.filter((item) => item.type === 'commit').at(-1);
  const commitAuthor = commit === undefined ? pullRequest.author : commit.author;
  return {
    nodes: [{ commit: { committedDate: commit?.createdAt ?? pullRequest.createdAt, author: { user: commitAuthor === null ? null : { login: commitAuthor.login } } } }],
  };
}

/** `baseRepository` of a pull request: what the signed-in user can do in the repository it merges into. */
function baseRepositoryShape(pullRequest: MockPullRequestConversation, login: string) {
  return { viewerPermission: viewerPermissionOf(repoOfUrl(pullRequest.htmlUrl), login) };
}

const LABEL_COLORS: Record<string, string> = {
  bug: 'd73a4a',
  enhancement: 'a2eeef',
  'good first issue': '7057ff',
  'needs triage': 'fbca04',
  documentation: '0075ca',
  dependencies: '0366d6',
  regression: 'b60205',
  'priority: high': '5319e7',
  'needs design': 'ffffff',
  'customer report': '0e8a16',
};

/** A label's name and color. The `area:` labels share one color, as a repository often does for a group. */
function labelNode(name: string) {
  return { name, color: LABEL_COLORS[name] ?? (name.startsWith('area: ') ? 'c5def5' : 'ededed') };
}

/** `labels` of an issue or pull request: those its timeline's label events leave on it. */
function labelsShape({ timeline }: MockIssueConversation | MockPullRequestConversation) {
  const names = new Set<string>();
  for (const item of timeline) {
    if (item.type === 'labeled') {
      names.add(item.label);
    } else if (item.type === 'unlabeled') {
      names.delete(item.label);
    }
  }
  return { nodes: [...names].map(labelNode) };
}

/** `issueOrPullRequest` for an `ActivityBatch` alias. `viewerDidAuthor` compares the author with the signed-in login. */
export function issueActivityShape(conversation: MockIssueConversation | MockPullRequestConversation, login: string, ref: ActivityRef) {
  return {
    __typename: conversation.kind === 'pullRequest' ? 'PullRequest' : 'Issue',
    viewerDidAuthor: conversation.author.login === login,
    ...authored(conversation.author, repoOfUrl(conversation.htmlUrl)),
    state: conversation.state,
    labels: labelsShape(conversation),
    ...(conversation.kind === 'issue'
      ? { stateReason: conversation.stateReason, status: issueStatusShape(conversation) }
      : { isDraft: conversation.isDraft, ...headBranchShape(conversation), baseRepository: baseRepositoryShape(conversation, login), commits: headCommitShape(conversation), reviews: activityReviews(conversation, ref) }),
    body: conversation.body,
    createdAt: conversation.createdAt,
    timelineItems: lastPage(activityNodes(conversation, ref), ACTIVITY_TIMELINE_ITEMS),
  };
}

/** `issueOrPullRequest` for an `ActivityPages` alias: the page of timeline items before `before`. */
export function issueEarlierShape(conversation: MockIssueConversation | MockPullRequestConversation, _login: string, ref: ActivityRef, before?: string) {
  return {
    __typename: conversation.kind === 'pullRequest' ? 'PullRequest' : 'Issue',
    timelineItems: lastPage(activityNodes(conversation, ref), ACTIVITY_EARLIER_ITEMS, before),
  };
}

/** The discussion comments the activity query reads, with their last replies, as nodes. */
function discussionNodes(discussion: MockDiscussionConversation, ref: ActivityRef) {
  const pageUrl = baseUrl(ref, 'discussions');
  const commentUrl = (id: string, position: number) => `${pageUrl}#discussioncomment-${numericId(id, position)}`;
  const repo = repoOfUrl(pageUrl);
  return discussion.comments.map((comment, position) => ({
    ...bodyAndTime(comment, repo),
    url: commentUrl(comment.id, position),
    replies: {
      nodes: comment.replies.map((reply, index) => ({ ...bodyAndTime(reply, repo), url: commentUrl(reply.id, nestedPosition(position, index)) })).slice(-ACTIVITY_NESTED_ITEMS),
    },
  }));
}

/** `discussion` for an `ActivityBatch` alias. */
export function discussionActivityShape(discussion: MockDiscussionConversation, login: string, ref: ActivityRef) {
  return {
    viewerDidAuthor: discussion.author.login === login,
    ...authored(discussion.author, repoOfUrl(discussion.htmlUrl)),
    body: discussion.body,
    createdAt: discussion.createdAt,
    comments: lastPage(discussionNodes(discussion, ref), ACTIVITY_NESTED_ITEMS),
  };
}

/** `discussion` for an `ActivityPages` alias: the page of comments before `before`. */
export function discussionEarlierShape(discussion: MockDiscussionConversation, _login: string, ref: ActivityRef, before?: string) {
  return { comments: lastPage(discussionNodes(discussion, ref), ACTIVITY_EARLIER_ITEMS, before) };
}

/** `issueOrPullRequest` for a `StateBatch` alias: the fields of `IssueStateFields`, with no timeline. */
export function issueStateShape(conversation: MockIssueConversation | MockPullRequestConversation, login: string) {
  return {
    __typename: conversation.kind === 'pullRequest' ? 'PullRequest' : 'Issue',
    viewerDidAuthor: conversation.author.login === login,
    ...authored(conversation.author, repoOfUrl(conversation.htmlUrl)),
    state: conversation.state,
    labels: labelsShape(conversation),
    ...(conversation.kind === 'issue'
      ? { stateReason: conversation.stateReason, status: issueStatusShape(conversation) }
      : { isDraft: conversation.isDraft, ...headBranchShape(conversation), baseRepository: baseRepositoryShape(conversation, login) }),
  };
}

/** `issueOrPullRequest` for a `BranchBatch` alias: the fields of `IssueBranchFields`. Only a pull request has a head branch. */
export function issueBranchShape(conversation: MockIssueConversation | MockPullRequestConversation) {
  return {
    __typename: conversation.kind === 'pullRequest' ? 'PullRequest' : 'Issue',
    ...(conversation.kind === 'pullRequest' ? headBranchShape(conversation) : {}),
  };
}

/** A pull request in a `CommitPullRequests` or `BranchPullRequestsBatch` answer. */
export function commitPullRequestShape(pullRequest: MockPullRequestConversation, login: string) {
  return {
    number: pullRequest.number,
    title: pullRequest.title,
    isCrossRepository: false,
    headRefName: pullRequest.headRefName,
    headRefOid: pullRequest.headRefOid,
    viewerDidAuthor: pullRequest.author.login === login,
    ...authored(pullRequest.author, repoOfUrl(pullRequest.htmlUrl)),
    state: pullRequest.state,
    isDraft: pullRequest.isDraft,
    baseRepository: baseRepositoryShape(pullRequest, login),
  };
}

/** A node of `WorkflowWaits`: `CommitPullRequestFields`, the base repository under its alias, and the head commit's check suites. */
export function workflowWaitShape(repository: MockInbox['repos'][number], pullRequest: MockPullRequestConversation, login: string) {
  const { name, full_name, html_url, owner } = repository;
  const since = pullRequest.workflowsWaitingSince;
  return {
    ...commitPullRequestShape(pullRequest, login),
    waitRepository: { name, nameWithOwner: full_name, url: html_url, isPrivate: repository.private, owner: { __typename: owner.type, login: owner.login, avatarUrl: owner.avatar_url } },
    commits: { nodes: [{ commit: { checkSuites: { nodes: since === undefined ? [] : [{ conclusion: 'ACTION_REQUIRED', createdAt: since }] } } }] },
  };
}

/** `issueOrPullRequest` for a `CheckStatusBatch` alias: the fields of `PullRequestCheckStatusFields`. Its state is the one `PullRequestChecks` reports. */
export function checkStatusShape(pullRequest: MockPullRequestConversation) {
  const { checks, isDraft } = pullRequest;
  return { __typename: 'PullRequest', state: pullRequest.state, isDraft, commits: { nodes: [{ commit: { statusCheckRollup: checks ? { state: checks.state } : null } }] } };
}

/** `discussion` for a `StateBatch` alias. */
export function discussionStateShape(discussion: MockDiscussionConversation, login: string) {
  return { viewerDidAuthor: discussion.author.login === login, ...authored(discussion.author, repoOfUrl(discussion.htmlUrl)) };
}

function detailsUser({ login, avatarUrl }: MockAuthor) {
  return { login, avatarUrl };
}

function detailsReviewRequest({ asCodeOwner, reviewer }: MockDetailsReviewRequest) {
  return {
    asCodeOwner,
    requestedReviewer: reviewer.kind === 'user' ? { __typename: 'User', ...detailsUser(reviewer.user) } : { __typename: 'Team', teamName: reviewer.name, teamAvatarUrl: reviewer.avatarUrl },
  };
}

function detailsReview({ state, author: reviewer }: MockDetailsReview) {
  return { state, author: detailsUser(reviewer) };
}

/** The fields both details queries select. `projectItems` is answered only for a query that asks for it. */
function detailsShape({ assignees = [], projects: items = [], milestone }: MockDetails, includeProjects: boolean) {
  return {
    assignedActors: { nodes: assignees.map(detailsUser) },
    ...(includeProjects && {
      projectItems: { nodes: items.map(({ title, url, status, isArchived }) => ({ isArchived, project: { title, url }, fieldValueByName: { name: status } })) },
    }),
    milestone: milestone ?? null,
  };
}

/** `issue` for an `IssueDetails` query. */
export function issueDetailsShape({ details = {} }: MockIssueConversation, includeProjects: boolean) {
  return {
    ...detailsShape(details, includeProjects),
    closedByPullRequestsReferences: { nodes: (details.linkedItems ?? []).map(({ state, isDraft, title, number, url }) => ({ state, isDraft, title, number, url })) },
  };
}

/** `pullRequest` for a `PullRequestDetails` query. In a stack, the base branch is the head of the pull request below. */
export function pullRequestDetailsShape(pullRequest: MockPullRequestConversation, includeProjects: boolean) {
  const { details = {}, stack } = pullRequest;
  return {
    baseRefName: stack ? (stack.below.at(-1)?.headRefName ?? stack.baseRefName) : 'main',
    headRefName: pullRequest.headRefName,
    author: { login: pullRequest.author.login },
    reviewRequests: { nodes: (details.reviewRequests ?? []).map(detailsReviewRequest) },
    latestReviews: { nodes: (details.latestReviews ?? []).map(detailsReview) },
    latestOpinionatedReviews: { nodes: (details.latestOpinionatedReviews ?? []).map(detailsReview) },
    ...detailsShape(details, includeProjects),
    closingIssuesReferences: { nodes: (details.linkedItems ?? []).map(({ state, title, number, url }) => ({ state, stateReason: null, status: null, title, number, url })) },
  };
}
