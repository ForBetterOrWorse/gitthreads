import type { components } from '@octokit/openapi-types';
import { mockAvatarUrl } from './avatar';
import { codeBlocks } from './code-blocks';
import { linkComment, linkPost } from './links';
import { escapeHtml, paragraph, paragraphHtml, type RenderedBody } from './markdown';
import { discussionPost, distinct, issuePost, pullRequestPost, quoteExchange } from './posts';
import { createRandom, type Random, type WeightedEntry } from './random';
import { viewerPermissionOf } from './repo-roles';

type ThreadSchema = components['schemas']['thread'];
type Repository = components['schemas']['minimal-repository'];
type SimpleUser = components['schemas']['simple-user'];
type WorkflowRunSchema = components['schemas']['workflow-run'];
type JobSchema = components['schemas']['job'];

export const subjectTypes = ['Issue', 'PullRequest', 'Discussion', 'Release', 'Commit', 'CheckSuite', 'WorkflowRun', 'RepositoryVulnerabilityAlert', 'RepositoryDependabotAlertsThread', 'RepositoryAdvisory', 'RepositoryInvitation', 'Other'] as const;

export type SubjectType = (typeof subjectTypes)[number];

export type MockNotification = Omit<ThreadSchema, 'subject'> & {
  subject: Omit<ThreadSchema['subject'], 'url' | 'latest_comment_url'> & {
    url: string | null;
    latest_comment_url: string | null;
  };
};

export interface MockUser {
  id: number;
  login: string;
  avatarUrl: string;
}

export interface MockAuthor {
  login: string;
  avatarUrl: string;
  /** Set on a bot account. GraphQL reports its `__typename` as `Bot`, and REST adds a `[bot]` suffix to its login. */
  isBot?: true;
}

/** The last edit of a post, comment, or review. */
export interface MockEdit {
  at: string;
  by: string;
  /** The author's versions before it, newest first, ending with the text as first posted. */
  earlier: { at: string; body: string }[];
}

export interface MockComment {
  id: string;
  author: MockAuthor;
  createdAt: string;
  body: string;
  bodyHtml: string;
  /** Set when a maintainer minimized the comment. `reason` is GitHub's `minimizedReason` string, or `null` when GitHub gives none. Left out for a comment that is not minimized. */
  minimized?: { reason: string | null };
  /** Left out for a comment that was never edited. */
  edited?: MockEdit;
}

export interface MockReviewComment extends MockComment {
  path: string;
  diffHunk: string;
  /** The id of the first comment of the thread this one answers. Every comment of a thread shares its starter's path and diff hunk. */
  replyTo?: string;
}

export type MockReviewState = 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED';

export interface MockReview extends MockComment {
  state: MockReviewState;
  comments: MockReviewComment[];
  /** The teams (`org/slug`) the review was submitted on behalf of. */
  onBehalfOf?: string[];
  /** Set when a dismissal event follows the review. The conversation queries then report its state as `DISMISSED`; `state` stays the state it had. */
  dismissed?: true;
}

export interface MockStateEvent {
  id: string;
  event: 'merged' | 'closed' | 'reopened';
  actor: string | null;
  /** Set on `closed` events. GitHub sends `COMPLETED` on every pull request's closed event. */
  stateReason?: MockCloseReason;
  /** Set on some `closed` events of issues: what closed the issue. */
  closer?: MockCloser;
  /** Set on `closed` events whose `stateReason` is `DUPLICATE`: the issue this one duplicates. */
  duplicateOf?: MockLinked;
  /** Set on some `merged` events. */
  mergeCommit?: MockCommitRef;
  /** Set on `merged` events: the branch merged into. */
  mergeRefName?: string;
  createdAt: string;
}

export interface MockCommitRef {
  abbreviatedOid: string;
  headline: string;
  htmlUrl: string;
  nameWithOwner: string;
}

/** What closed an issue, as GitHub's `Closer` union. */
export type MockCloser = ({ kind: 'commit' } & MockCommitRef) | { kind: 'pullRequest'; linked: MockLinked };

export type MockCloseReason = 'COMPLETED' | 'NOT_PLANNED' | 'DUPLICATE';

/** One state event for `buildTimeline`. `withPrevious` gives it the time and actor of the event before it, as GitHub records a merge's closed event. */
interface TimelineEvent {
  event: MockStateEvent['event'];
  stateReason?: MockCloseReason;
  withPrevious?: true;
}

/** A review request naming one user or one team (`org/slug`). */
export interface MockReviewRequest {
  id: string;
  actor: string;
  reviewer: { kind: 'user'; login: string } | { kind: 'team'; slug: string };
  createdAt: string;
}

export interface MockAssignment {
  id: string;
  actor: string;
  assignee: string;
  createdAt: string;
}

/** A commit pushed to a pull request. `author` is null when the commit's email matches no account. `createdAt` is the committed date, which can be older than the items before it. */
export interface MockCommit {
  id: string;
  abbreviatedOid: string;
  htmlUrl: string;
  headline: string;
  author: MockAuthor | null;
  authorName: string;
  createdAt: string;
  /** The commit's `statusCheckRollup.state`. Unset for a commit with no checks. */
  checkState?: MockStatusContext['state'];
}

export interface MockForcePush {
  id: string;
  actor: string;
  refName: string;
  beforeOid: string;
  afterOid: string;
  createdAt: string;
}

/** A pull request marked ready for review, or converted to a draft. */
export interface MockDraftChange {
  id: string;
  actor: string;
  createdAt: string;
}

/** The issue or pull request on the other side of a link event. */
export interface MockLinked {
  kind: 'issue' | 'pullRequest';
  number: number;
  title: string;
  nameWithOwner: string;
  htmlUrl: string;
  /** Left out for an open one. */
  state?: 'MERGED' | 'CLOSED';
  /** Only a closed issue has it. */
  stateReason?: 'COMPLETED' | 'NOT_PLANNED';
}

export interface MockLinkEvent {
  id: string;
  actor: string;
  linked: MockLinked;
  createdAt: string;
}

/** Another issue or pull request mentioned the conversation. */
export interface MockCrossReference {
  id: string;
  actor: string;
  source: MockLinked;
  isCrossRepository: boolean;
  willCloseTarget: boolean;
  createdAt: string;
}

/** A commit mentioned the conversation. */
export interface MockCommitReference {
  id: string;
  actor: string;
  abbreviatedOid: string;
  headline: string;
  htmlUrl: string;
  nameWithOwner: string;
  isCrossRepository: boolean;
  /** The commit's author account, `null` when its email matches none. */
  author: MockAuthor | null;
  authorName: string;
  createdAt: string;
}

export interface MockLabelChange {
  id: string;
  actor: string;
  label: string;
  createdAt: string;
}

export interface MockMilestoneChange {
  id: string;
  actor: string;
  title: string;
  createdAt: string;
}

export interface MockTitleChange {
  id: string;
  actor: string;
  previousTitle: string;
  currentTitle: string;
  createdAt: string;
}

export interface MockBaseChange {
  id: string;
  actor: string;
  previousRef: string;
  currentRef: string;
  createdAt: string;
}

export interface MockDismissal {
  id: string;
  actor: string;
  /** The id of the dismissed review. */
  reviewId: string;
  /** The state the review had before it was dismissed. */
  previousReviewState: MockReviewState;
  reviewAuthor: string;
  reviewUrl: string;
  /** The commit whose push made the review stale. */
  staleCommit: { abbreviatedOid: string; headline: string; htmlUrl: string } | null;
  message: string | null;
  createdAt: string;
}

/** An event that records only who did it and when. */
export interface MockPlainEvent {
  id: string;
  actor: string;
  createdAt: string;
}

export interface MockHeadRefChange extends MockPlainEvent {
  refName: string;
}

export interface MockLock extends MockPlainEvent {
  /** A GraphQL `LockReason` value, or `null` when the locker gave no reason. */
  lockReason: 'OFF_TOPIC' | 'RESOLVED' | 'SPAM' | 'TOO_HEATED' | null;
}

export interface MockAutoMergeDisabled extends MockPlainEvent {
  /** `null` for a person who turned auto-merge off. */
  reason: string | null;
}

export interface MockTransfer extends MockPlainEvent {
  /** `null` when GitHub no longer returns the old repository. */
  fromRepository: string | null;
}

export interface MockProjectEvent extends MockPlainEvent {
  projectTitle: string;
  projectUrl: string;
}

export interface MockProjectStatusChange extends MockProjectEvent {
  previousStatus: string;
  status: string;
}

/** A parent issue or sub-issue named by a structure event. */
export interface MockRelatedIssue extends MockPlainEvent {
  related: MockLinked;
}

export interface MockIssueTypeChange extends MockPlainEvent {
  issueType: string;
  /** Set on a type change: the type the issue had before. */
  previousIssueType: string | null;
}

/** The GraphQL `IssueFields` member the field belongs to. A select field is served as options and the others as a plain value. */
export type MockIssueFieldKind = 'IssueFieldDate' | 'IssueFieldMultiSelect' | 'IssueFieldNumber' | 'IssueFieldSingleSelect' | 'IssueFieldText';

/** A change to an issue field. A multi-select value joins its options with a comma and a space. `null` is no value. */
export interface MockIssueFieldChange extends MockPlainEvent {
  fieldName: string;
  fieldKind: MockIssueFieldKind;
  previousValue: string | null;
  value: string | null;
}

export interface MockMergeQueueRemoval extends MockPlainEvent {
  /** `null` when GitHub gives no reason. */
  reason: string | null;
}

export interface MockStackEvent extends MockPlainEvent {
  stackNumber: number;
}

export interface MockBaseRefDeleted extends MockPlainEvent {
  refName: string;
}

/** GitHub's automatic move of a pull request from one base branch to another. */
export interface MockAutomaticBaseChange extends MockPlainEvent {
  oldBase: string;
  newBase: string;
}

export interface MockDiscussionConversion extends MockPlainEvent {
  discussionNumber: number;
  title: string;
  url: string;
}

export interface MockDeletedComment extends MockPlainEvent {
  /** The login of the deleted comment's author. */
  author: string;
}

export interface MockDeployment extends MockPlainEvent {
  environment: string;
}

export interface MockCommentPin extends MockPlainEvent {
  /** The link to the comment. */
  url: string;
}

export interface MockUserBlock extends MockPlainEvent {
  user: string;
  duration: 'ONE_DAY' | 'THREE_DAYS' | 'ONE_WEEK' | 'ONE_MONTH' | 'PERMANENT';
}

/** A duplicate mark. `side` is what this conversation is: the duplicate (`other` is the canonical) or the canonical (`other` is the duplicate). */
export interface MockDuplicateMark extends MockPlainEvent {
  side: 'duplicate' | 'canonical';
  other: MockLinked;
  isCrossRepository: boolean;
}

/** Timeline items only the conversation queries read. The activity check never asks for them. */
export type MockConversationOnlyItem =
  | ({ type: 'commit' } & MockCommit)
  | ({ type: 'force-pushed' } & MockForcePush)
  | ({ type: 'ready-for-review' } & MockDraftChange)
  | ({ type: 'converted-to-draft' } & MockDraftChange)
  | ({ type: 'connected' } & MockLinkEvent)
  | ({ type: 'disconnected' } & MockLinkEvent)
  | ({ type: 'cross-referenced' } & MockCrossReference)
  | ({ type: 'referenced' } & MockCommitReference)
  | ({ type: 'head-ref-deleted' | 'head-ref-restored' } & MockHeadRefChange)
  | ({ type: 'locked' } & MockLock)
  | ({ type: 'unlocked' | 'archived' | 'unarchived' | 'auto-merge-enabled' | 'auto-squash-enabled' | 'auto-rebase-enabled' | 'pinned' | 'unpinned' } & MockPlainEvent)
  | ({ type: 'auto-merge-disabled' } & MockAutoMergeDisabled)
  | ({ type: 'transferred' } & MockTransfer)
  | ({ type: 'marked-as-duplicate' | 'unmarked-as-duplicate' } & MockDuplicateMark)
  | ({ type: 'added-to-project' | 'removed-from-project' | 'converted-from-draft' } & MockProjectEvent)
  | ({ type: 'project-status-changed' } & MockProjectStatusChange)
  | ({ type: 'parent-issue-added' | 'parent-issue-removed' | 'sub-issue-added' | 'sub-issue-removed' } & MockRelatedIssue)
  | ({ type: 'issue-type-added' | 'issue-type-removed' | 'issue-type-changed' } & MockIssueTypeChange)
  | ({ type: 'issue-field-added' | 'issue-field-changed' | 'issue-field-removed' } & MockIssueFieldChange)
  | ({ type: 'blocked-by-added' | 'blocked-by-removed' | 'blocking-added' | 'blocking-removed' } & MockRelatedIssue)
  | ({ type: 'converted-to-discussion' } & MockDiscussionConversion)
  | ({ type: 'comment-deleted' } & MockDeletedComment)
  | ({ type: 'user-blocked' } & MockUserBlock)
  | ({ type: 'deployed' | 'deployment-environment-changed' } & MockDeployment)
  | ({ type: 'comment-pinned' | 'comment-unpinned' } & MockCommentPin)
  | ({ type: 'added-to-merge-queue' } & MockPlainEvent)
  | ({ type: 'removed-from-merge-queue' } & MockMergeQueueRemoval)
  | ({ type: 'added-to-stack' | 'removed-from-stack' } & MockStackEvent)
  | ({ type: 'base-ref-deleted' } & MockBaseRefDeleted)
  | ({ type: 'base-ref-force-pushed' } & MockForcePush)
  | ({ type: 'automatic-base-change-succeeded' | 'automatic-base-change-failed' } & MockAutomaticBaseChange)
  | ({ type: 'labeled' | 'unlabeled' } & MockLabelChange)
  | ({ type: 'milestoned' | 'demilestoned' } & MockMilestoneChange)
  | ({ type: 'renamed-title' } & MockTitleChange)
  | ({ type: 'base-ref-changed' } & MockBaseChange)
  | ({ type: 'unassigned' } & MockAssignment)
  | ({ type: 'review-request-removed' } & MockReviewRequest)
  | ({ type: 'review-dismissed' } & MockDismissal);

export type MockTimelineItem =
  ({ type: 'comment' } & MockComment) | ({ type: 'review' } & MockReview) | ({ type: 'event' } & MockStateEvent) | ({ type: 'review-requested' } & MockReviewRequest) | ({ type: 'assigned' } & MockAssignment) | MockConversationOnlyItem;

const CONVERSATION_ONLY_TYPES: ReadonlySet<MockTimelineItem['type']> = new Set([
  'commit',
  'force-pushed',
  'ready-for-review',
  'converted-to-draft',
  'connected',
  'disconnected',
  'cross-referenced',
  'referenced',
  'head-ref-deleted',
  'head-ref-restored',
  'locked',
  'unlocked',
  'archived',
  'unarchived',
  'auto-merge-enabled',
  'auto-squash-enabled',
  'auto-rebase-enabled',
  'auto-merge-disabled',
  'transferred',
  'marked-as-duplicate',
  'unmarked-as-duplicate',
  'pinned',
  'unpinned',
  'added-to-project',
  'removed-from-project',
  'project-status-changed',
  'converted-from-draft',
  'parent-issue-added',
  'parent-issue-removed',
  'sub-issue-added',
  'sub-issue-removed',
  'issue-type-added',
  'issue-type-removed',
  'issue-type-changed',
  'issue-field-added',
  'issue-field-changed',
  'issue-field-removed',
  'blocked-by-added',
  'blocked-by-removed',
  'blocking-added',
  'blocking-removed',
  'converted-to-discussion',
  'comment-deleted',
  'user-blocked',
  'deployed',
  'deployment-environment-changed',
  'comment-pinned',
  'comment-unpinned',
  'added-to-merge-queue',
  'removed-from-merge-queue',
  'added-to-stack',
  'removed-from-stack',
  'base-ref-deleted',
  'base-ref-force-pushed',
  'automatic-base-change-succeeded',
  'automatic-base-change-failed',
  'labeled',
  'unlabeled',
  'milestoned',
  'demilestoned',
  'renamed-title',
  'base-ref-changed',
  'unassigned',
  'review-request-removed',
  'review-dismissed',
]);

export function isConversationOnly(item: MockTimelineItem): item is MockConversationOnlyItem {
  return CONVERSATION_ONLY_TYPES.has(item.type);
}

export type MockIssueStateReason = MockCloseReason | 'REOPENED';

export interface MockDiscussionComment extends MockComment {
  replies: MockComment[];
}

export interface MockHeadRef {
  id: string;
  name: string;
  target: { oid: string };
  /** The classic branch protection rule, or `null` when none applies. Deleting is forbidden when `allowsDeletions` is `false`. */
  refUpdateRule: { allowsDeletions: boolean } | null;
  /** The `RepositoryRuleType` of each rule of the active rulesets that apply to the branch. `DELETION` forbids deleting it. */
  rules: string[];
}

export interface MockDetailsReview {
  state: MockReviewState;
  author: MockAuthor;
}

export interface MockDetailsReviewRequest {
  asCodeOwner: boolean;
  reviewer: { kind: 'user'; user: MockAuthor } | { kind: 'team'; name: string; avatarUrl: string };
}

/** A project item. An archived one is still in GitHub's answer. */
export interface MockDetailsProject {
  title: string;
  url: string;
  status: string;
  isArchived: boolean;
}

/** An issue that a pull request closes, or a pull request that closes an issue. */
export interface MockDetailsLinkedItem {
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
  title: string;
  number: number;
  url: string;
}

/** What the details queries answer beyond the conversation. A field left out is empty. */
export interface MockDetails {
  reviewRequests?: MockDetailsReviewRequest[];
  latestReviews?: MockDetailsReview[];
  latestOpinionatedReviews?: MockDetailsReview[];
  assignees?: MockAuthor[];
  projects?: MockDetailsProject[];
  milestone?: { title: string; url: string };
  linkedItems?: MockDetailsLinkedItem[];
}

export interface MockIssueConversation {
  kind: 'issue';
  title: string;
  number: number;
  state: 'OPEN' | 'CLOSED';
  stateReason: MockIssueStateReason | null;
  /** The name of the issue's status. `null` for every status the app does not read. */
  status: 'Draft' | null;
  htmlUrl: string;
  body: string;
  bodyHtml: string;
  author: MockAuthor;
  createdAt: string;
  timeline: MockTimelineItem[];
  details?: MockDetails;
  /** Left out for a description that was never edited. */
  edited?: MockEdit;
}

export interface MockCheckRun {
  __typename: 'CheckRun';
  name: string;
  /** A GraphQL `CheckStatusState` value. */
  status: 'COMPLETED' | 'IN_PROGRESS' | 'PENDING' | 'QUEUED' | 'REQUESTED' | 'WAITING';
  /** A GraphQL `CheckConclusionState` value, or `null` until the check completes. */
  conclusion: 'ACTION_REQUIRED' | 'CANCELLED' | 'FAILURE' | 'NEUTRAL' | 'SKIPPED' | 'STALE' | 'STARTUP_FAILURE' | 'SUCCESS' | 'TIMED_OUT' | null;
  startedAt: string | null;
  completedAt: string | null;
  detailsUrl: string | null;
  isRequired: boolean;
  /** The workflow run behind a GitHub Actions check, or `null` for a third-party app. */
  workflow: { name: string; event: string } | null;
  appName: string;
}

export interface MockStatusContext {
  __typename: 'StatusContext';
  context: string;
  /** A GraphQL `StatusState` value. */
  state: 'ERROR' | 'EXPECTED' | 'FAILURE' | 'PENDING' | 'SUCCESS';
  description: string | null;
  targetUrl: string | null;
  createdAt: string;
  isRequired: boolean;
}

/** The status check rollup of a pull request's head commit. A pull request without one has `checks` of `null` or unset. */
export interface MockPullRequestChecks {
  /** A GraphQL `StatusState` value. */
  state: MockStatusContext['state'];
  contexts: (MockCheckRun | MockStatusContext)[];
}

/** Another pull request in a stack. It has no thread of its own. */
export interface MockStackEntry {
  number: number;
  title: string;
  state: MockPullRequestConversation['state'];
  isDraft: boolean;
  headRefName: string;
  checkState: MockStatusContext['state'] | null;
  /** Whether auto-merge covers it, turned on for it or for a pull request above it. */
  autoMerge?: boolean;
  /** The checks that a ruleset on this pull request's base branch requires. */
  requiredChecks?: readonly string[];
}

/** A chain of pull requests that build on each other. The one that holds this sits between `below` and `above`, both listed bottom first. */
export interface MockStack {
  number: number;
  baseRefName: string;
  below: readonly MockStackEntry[];
  above: readonly MockStackEntry[];
}

export interface MockPullRequestConversation {
  kind: 'pullRequest';
  title: string;
  number: number;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  isDraft: boolean;
  merged: boolean;
  htmlUrl: string;
  body: string;
  bodyHtml: string;
  author: MockAuthor;
  createdAt: string;
  headRefName: string;
  headRefOid: string;
  headRef: MockHeadRef | null;
  headRepository: { nameWithOwner: string; viewerPermission: string; defaultBranchRef: { name: string } };
  timeline: MockTimelineItem[];
  /** Unset until something changes the pull request apart from its notification: it is then the notification's `updated_at`. */
  updatedAt?: string;
  checks?: MockPullRequestChecks | null;
  /** The checks that a ruleset on the base branch requires. */
  requiredChecks?: readonly string[];
  mergeConflicts?: boolean;
  /** Whether auto-merge was turned on for it. */
  autoMerge?: boolean;
  /** Unset for a pull request in no stack. */
  stack?: MockStack;
  /** Set while its workflows are held until a maintainer approves them: when the wait began. */
  workflowsWaitingSince?: string;
  details?: MockDetails;
}

export interface MockDiscussionConversation {
  kind: 'discussion';
  title: string;
  number: number;
  closed: boolean;
  htmlUrl: string;
  body: string;
  bodyHtml: string;
  author: MockAuthor;
  createdAt: string;
  updatedAt: string;
  /** Left out for a discussion with no labels. */
  labels?: readonly string[];
  comments: MockDiscussionComment[];
}

export interface MockCommitConversation {
  kind: 'commit';
  title: string;
  oid: string;
  htmlUrl: string;
  messageHeadline: string;
  messageBody: string;
  messageBodyHtml: string;
  author: MockAuthor;
  committedDate: string;
  comments: MockComment[];
}

export interface MockReleaseConversation {
  kind: 'release';
  title: string;
  id: number;
  name: string;
  tagName: string;
  htmlUrl: string;
  bodyHtml: string;
  author: MockAuthor;
  publishedAt: string;
  draft: boolean;
  prerelease: boolean;
}

export interface MockNoConversation {
  kind: 'none';
  title: string;
}

export type MockConversation = MockIssueConversation | MockPullRequestConversation | MockDiscussionConversation | MockCommitConversation | MockReleaseConversation | MockNoConversation;

/** How a failing request fails. Each kind is a response GitHub gives. */
export type MockFailureKind = 'serverError' | 'rateLimited' | 'forbidden' | 'notFound' | 'restricted' | 'branchProtected' | 'httpError';

/**
 * The request of a thread that fails: `conversation` is the conversation request of its type (the GraphQL query, or the REST
 * release or workflow runs request), `checks` the pull request checks query, `details` the issue or pull request details query.
 */
export type MockFailureOperation = 'conversation' | 'checks' | 'details' | 'deleteRef';

export interface MockFailure {
  operation: MockFailureOperation;
  kind: MockFailureKind;
  /**
   * Unset: every request fails. `afterRefresh`: the first request succeeds and moves the thread's `updated_at` forward, so the
   * app's next sync sees a change and asks again; every request after a notifications listing has shown that change fails.
   */
  timing?: 'afterRefresh';
}

/** What forbids deleting a merged pull request's branch: a classic branch protection rule or a ruleset with a deletion rule. */
export type MockBranchProtection = 'branchProtection' | 'ruleset';

/** How a merged pull request changes after its first answer, so the re-check before Delete branch refuses. */
export type MockBranchChange = 'newCommits' | 'defaultBranch';

export interface MockThread {
  notification: MockNotification;
  conversation: MockConversation;
  latestCommentBody: string | null;
  /** Set on most mock-case threads: one request of the thread fails this way, and every other request succeeds. */
  failure?: MockFailure;
  /** Set on the mock-case pull requests that change between display and Delete branch. `DeleteRef` never removes their branch. */
  branchChange?: MockBranchChange;
  /** Set on a pull request whose second timeline item is a cross-reference from a repository the token cannot read: GitHub answers with that node null and an error scoped to it, and every other row is intact. */
  unreadableReference?: true;
}

/** The fields of GitHub's workflow run that the app reads, under GitHub's names. */
export type MockWorkflowRun = Pick<
  WorkflowRunSchema,
  'name' | 'head_branch' | 'head_sha' | 'run_number' | 'event' | 'status' | 'conclusion' | 'run_attempt' | 'workflow_id' | 'html_url' | 'created_at' | 'updated_at' | 'run_started_at' | 'actor' | 'triggering_actor'
> & {
  id: number;
  head_commit: { id: string; message: string };
  repository: Pick<Repository, 'id' | 'name' | 'full_name' | 'html_url'>;
};

/** The fields of GitHub's workflow job that the app reads, under GitHub's names. */
export type MockWorkflowJob = Pick<JobSchema, 'name' | 'status' | 'conclusion' | 'started_at' | 'completed_at' | 'html_url'> & {
  id: number;
  run_id: number;
  steps: Pick<NonNullable<JobSchema['steps']>[number], 'name' | 'number' | 'status' | 'conclusion' | 'started_at' | 'completed_at'>[];
};

export interface MockInbox {
  user: MockUser;
  teams: string[];
  repos: Repository[];
  threads: MockThread[];
  /** Workflow runs of every repository, for the CI threads. */
  workflowRuns: MockWorkflowRun[];
  /** The jobs of those runs. */
  workflowJobs: MockWorkflowJob[];
  /** Pull requests with no notification of their own, which the notifications listing leaves out. */
  unlistedPullRequests: MockRepositoryPullRequest[];
}

export interface MockRepositoryPullRequest {
  repository: Repository;
  conversation: MockPullRequestConversation;
}

/** Every pull request of an inbox. `thread` is its notification, or null when it has none. */
export function pullRequestsOf(inbox: MockInbox): (MockRepositoryPullRequest & { thread: MockThread | null })[] {
  const listed = inbox.threads.flatMap((thread) => (thread.conversation.kind === 'pullRequest' ? [{ repository: thread.notification.repository, conversation: thread.conversation, thread }] : []));
  return [...listed, ...inbox.unlistedPullRequests.map((pullRequest) => ({ ...pullRequest, thread: null }))];
}

/** The number for a new issue or pull request of a repository, above every one the inbox holds there. */
export function nextNumberIn(inbox: Pick<MockInbox, 'threads' | 'unlistedPullRequests'>, repo: string): number {
  const conversations = [
    ...inbox.threads.filter(({ notification }) => notification.repository.full_name === repo).map(({ conversation }) => conversation),
    ...inbox.unlistedPullRequests.filter(({ repository }) => repository.full_name === repo).map(({ conversation }) => conversation),
  ];
  return conversations.reduce((highest, conversation) => ('number' in conversation ? Math.max(highest, conversation.number) : highest), 0) + 1;
}

export interface GenerateInboxOptions {
  seed?: number;
  threadCount?: number;
  /** Login of the signed-in user. */
  login: string;
  /** GitHub user id of the signed-in user. */
  userId: number;
  teams?: string[];
  /** Adds the `mock-org/mock-cases` repository and its threads, each showing one case, such as a request that fails. */
  mockCases?: boolean;
}

type PullRequestOutcome = 'open' | 'draft' | 'closed' | 'merged-live' | 'merged-deleted';

interface ThreadPlan {
  reason: string;
  type: SubjectType;
  outcome?: PullRequestOutcome;
  reviewState?: MockReviewState;
  mentionFollowup?: boolean;
  /** Who the review request names. Every `review_requested` plan names the user unless this says otherwise. */
  reviewers?: readonly ('user' | 'team')[];
  /** Closes an issue with this reason. */
  issueClose?: MockCloseReason;
  /** Gives an issue the Draft status. Needs `justOpened`, which keeps the issue open. */
  issueDraft?: boolean;
  /** The user read the thread after the mention and before a newer plain comment. Needs `mentionFollowup`. */
  readAfterMention?: boolean;
  /** Puts the thread in a repository of the signed-in user (`self`) or of another person (`person`). */
  owner?: 'self' | 'person';
  /** Puts every thread that has it in one repository of the user's own, so a CI thread has an open pull request of theirs to belong to. */
  ownProject?: boolean;
  /** Two mentions with other comments between them, and a plain comment last. */
  separatedMentions?: boolean;
  /** Puts the mention in the middle of a long review of many comment threads, so opening the mention hides the rest. Needs `mentionFollowup`. */
  mentionInReview?: boolean;
  /** Also requests the user's review on a mention thread, so one thread holds a mention and a review request. */
  alsoReviewRequested?: boolean;
  /** Keeps the thread unread and never read, so every event counts toward Need attention. */
  neverRead?: boolean;
  /**
   * The notification is for the opening of the issue, pull request, or discussion: it is open, the post is its only entry
   * (holding the mention of a mention plan), it was created at the notification time or seconds before any review request
   * or assignment, and it was never read.
   */
  justOpened?: boolean;
  /** Ends the conversation with a reply that quotes the comment before it. Issues and pull requests only. */
  quoteReply?: boolean;
  /**
   * Gives an issue `LONG_THREAD_COMMENTS` comments, read after the first `LONG_THREAD_READ`, so the conversation pane hides
   * the read middle and shows the newer comments after the "New since you last read" divider.
   */
  longThread?: boolean;
  /**
   * Gives a `CheckSuite` thread a failed run's title and decides how many workflow runs match it: `one` (with runs that each fail
   * one filter of the app's match), `many` (two runs that both match), or `none` (a failed run well outside the time window).
   */
  ciRunMatch?: 'one' | 'many' | 'none';
  /** The outcome phrase in a `CheckSuite` title. Defaults to `failed`. */
  ciOutcome?: CiOutcome;
  /** The attempt of the run. A title names it from attempt 2 on (`, Attempt #2`). Defaults to 1. */
  ciAttempt?: number;
}

/** The outcome phrases of a CI notification title. */
type CiOutcome = 'succeeded' | 'failed' | 'failed at startup' | 'cancelled' | 'skipped';

/** The conclusion of a workflow run. */
type RunConclusion = 'success' | 'failure' | 'startup_failure' | 'cancelled' | 'skipped';

/** The run conclusion that each title outcome phrase stands for. */
const ciOutcomeConclusions: Record<CiOutcome, RunConclusion> = {
  succeeded: 'success',
  failed: 'failure',
  'failed at startup': 'startup_failure',
  cancelled: 'cancelled',
  skipped: 'skipped',
};

interface Context {
  r: Random;
  login: string;
  teams: readonly string[];
  repos: Repository[];
  users: MockAuthor[];
  numbers: Map<string, number>;
  releases: Map<string, number>;
  idCounter: number;
  /** The CheckSuite threads built so far, for `addWorkflowRuns`. */
  ciThreads: CiThread[];
}

interface CiThread {
  threadId: string;
  repo: Repository;
  workflow: string;
  branch: string;
  outcome: NonNullable<ThreadPlan['ciRunMatch']>;
  conclusion: RunConclusion;
  attempt: number;
  /** Set for a seeded title form (any outcome but failed, or a re-run), which gets one run and no near misses. */
  form: boolean;
  /** Set for the seeded threads, which also get runs that each fail one filter. */
  seeded: boolean;
}

const BASE_TIME_MS = Date.UTC(2026, 10, 16, 12, 0, 0);
const SECOND_MS = 1000;
const HOUR_MS = 60 * 60 * SECOND_MS;
const MINUTE_MS = 60 * SECOND_MS;
const DAY_MINUTES = 24 * 60;
const UNREAD_PROBABILITY = 0.6;

const reasonWeights: readonly WeightedEntry<string>[] = [
  ['subscribed', 0.35],
  ['mention', 0.15],
  ['review_requested', 0.15],
  ['author', 0.1],
  ['comment', 0.08],
  ['assign', 0.05],
  ['state_change', 0.03],
  ['team_mention', 0.02],
  ['ci_activity', 0.02],
  ['security_alert', 0.02],
  ['approval_requested', 0.02],
  ['invitation', 0.01],
];

const typeWeightsByReason: Record<string, readonly WeightedEntry<SubjectType>[]> = {
  subscribed: [
    ['Issue', 40],
    ['PullRequest', 40],
    ['Release', 8],
    ['Discussion', 6],
    ['Commit', 3],
    ['Other', 3],
  ],
  mention: [
    ['Issue', 40],
    ['PullRequest', 40],
    ['Discussion', 12],
    ['Commit', 4],
    ['Release', 4],
  ],
  team_mention: [
    ['Issue', 40],
    ['PullRequest', 40],
    ['Discussion', 12],
    ['Commit', 4],
    ['Release', 4],
  ],
  review_requested: [['PullRequest', 1]],
  author: [
    ['Issue', 40],
    ['PullRequest', 50],
    ['Discussion', 10],
  ],
  comment: [
    ['Issue', 45],
    ['PullRequest', 45],
    ['Discussion', 7],
    ['Commit', 3],
  ],
  assign: [
    ['Issue', 50],
    ['PullRequest', 50],
  ],
  state_change: [
    ['Issue', 50],
    ['PullRequest', 50],
  ],
  ci_activity: [['CheckSuite', 1]],
  security_alert: [
    ['RepositoryVulnerabilityAlert', 1],
    ['RepositoryDependabotAlertsThread', 1],
  ],
  approval_requested: [['WorkflowRun', 1]],
  invitation: [['RepositoryInvitation', 1]],
};

const coveragePlans: readonly ThreadPlan[] = [
  { reason: 'assign', type: 'Issue' },
  { reason: 'assign', type: 'PullRequest' },
  { reason: 'review_requested', type: 'PullRequest', reviewState: 'COMMENTED' },
  { reason: 'author', type: 'PullRequest', outcome: 'open' },
  { reason: 'author', type: 'Issue' },
  { reason: 'author', type: 'Discussion' },
  { reason: 'mention', type: 'Issue' },
  { reason: 'mention', type: 'PullRequest' },
  { reason: 'mention', type: 'Discussion' },
  { reason: 'mention', type: 'Commit' },
  { reason: 'mention', type: 'Release' },
  { reason: 'mention', type: 'Issue', mentionFollowup: true },
  { reason: 'mention', type: 'PullRequest', mentionFollowup: true },
  { reason: 'mention', type: 'Discussion', mentionFollowup: true },
  { reason: 'team_mention', type: 'Issue' },
  { reason: 'team_mention', type: 'PullRequest' },
  { reason: 'team_mention', type: 'Discussion' },
  { reason: 'team_mention', type: 'Commit' },
  { reason: 'team_mention', type: 'Issue', mentionFollowup: true },
  { reason: 'approval_requested', type: 'WorkflowRun' },
  { reason: 'security_alert', type: 'RepositoryVulnerabilityAlert' },
  { reason: 'security_alert', type: 'RepositoryDependabotAlertsThread' },
  { reason: 'ci_activity', type: 'CheckSuite', ciRunMatch: 'one', owner: 'self', ownProject: true, neverRead: true },
  { reason: 'comment', type: 'RepositoryAdvisory', neverRead: true },
  { reason: 'invitation', type: 'RepositoryInvitation' },
  { reason: 'subscribed', type: 'Other' },
  { reason: 'subscribed', type: 'Release' },
  { reason: 'subscribed', type: 'Commit' },
  { reason: 'subscribed', type: 'Discussion' },
  { reason: 'subscribed', type: 'PullRequest', outcome: 'merged-live' },
  { reason: 'subscribed', type: 'PullRequest', outcome: 'merged-deleted' },
  { reason: 'subscribed', type: 'PullRequest', outcome: 'draft' },
  { reason: 'subscribed', type: 'PullRequest', outcome: 'closed' },
  { reason: 'state_change', type: 'Issue' },
  { reason: 'comment', type: 'Issue' },
  { reason: 'comment', type: 'Issue', quoteReply: true, neverRead: true },
  { reason: 'review_requested', type: 'PullRequest', reviewers: ['user'], neverRead: true },
  { reason: 'review_requested', type: 'PullRequest', reviewers: ['team'], neverRead: true },
  { reason: 'review_requested', type: 'PullRequest', reviewers: ['team', 'user'], neverRead: true },
  { reason: 'assign', type: 'Issue', neverRead: true },
  { reason: 'mention', type: 'Issue', mentionFollowup: true, readAfterMention: true },
  { reason: 'author', type: 'PullRequest', outcome: 'merged-live', neverRead: true },
  { reason: 'author', type: 'PullRequest', outcome: 'merged-live', owner: 'self' },
  { reason: 'author', type: 'PullRequest', outcome: 'merged-deleted' },
  { reason: 'author', type: 'PullRequest', outcome: 'closed', neverRead: true },
  { reason: 'author', type: 'Issue', issueClose: 'COMPLETED', neverRead: true },
  { reason: 'author', type: 'Issue', issueClose: 'NOT_PLANNED', neverRead: true },
  { reason: 'author', type: 'Issue', issueClose: 'DUPLICATE', neverRead: true },
  { reason: 'author', type: 'PullRequest', outcome: 'open', owner: 'self', ownProject: true, neverRead: true },
  { reason: 'author', type: 'PullRequest', outcome: 'draft', neverRead: true },
  { reason: 'subscribed', type: 'Issue', owner: 'person' },
  { reason: 'mention', type: 'PullRequest', owner: 'person', neverRead: true },
  { reason: 'mention', type: 'PullRequest', mentionFollowup: true, separatedMentions: true, neverRead: true },
  { reason: 'mention', type: 'PullRequest', alsoReviewRequested: true, neverRead: true },
  { reason: 'mention', type: 'PullRequest', mentionFollowup: true, mentionInReview: true, neverRead: true },
  { reason: 'subscribed', type: 'Issue', justOpened: true, issueDraft: true },
  { reason: 'subscribed', type: 'PullRequest', justOpened: true },
  { reason: 'subscribed', type: 'Discussion', justOpened: true },
  { reason: 'review_requested', type: 'PullRequest', justOpened: true },
  { reason: 'assign', type: 'Issue', justOpened: true },
  { reason: 'mention', type: 'Issue', justOpened: true },
  { reason: 'team_mention', type: 'PullRequest', justOpened: true },
  { reason: 'ci_activity', type: 'CheckSuite', ciRunMatch: 'many' },
  { reason: 'ci_activity', type: 'CheckSuite', ciRunMatch: 'none' },
  { reason: 'ci_activity', type: 'CheckSuite', ciRunMatch: 'one', ciOutcome: 'succeeded' },
  { reason: 'ci_activity', type: 'CheckSuite', ciRunMatch: 'one', ciOutcome: 'failed at startup' },
  { reason: 'ci_activity', type: 'CheckSuite', ciRunMatch: 'one', ciOutcome: 'cancelled' },
  { reason: 'ci_activity', type: 'CheckSuite', ciRunMatch: 'one', ciOutcome: 'skipped' },
  { reason: 'ci_activity', type: 'CheckSuite', ciRunMatch: 'one', ciOutcome: 'failed', ciAttempt: 2 },
  { reason: 'comment', type: 'Issue', longThread: true },
];

const orgs: readonly { login: string; repos: readonly (readonly [name: string, isPrivate: boolean])[] }[] = [
  {
    login: 'mock-org',
    repos: [
      ['web-app', false],
      ['api-server', true],
      ['design-system', false],
    ],
  },
  {
    login: 'acme-labs',
    repos: [
      ['rocket', false],
      ['telemetry', true],
    ],
  },
  {
    login: 'octo-widgets',
    repos: [
      ['widget-kit', false],
      ['docs', false],
      ['billing', true],
    ],
  },
  {
    login: 'night-owl-dev',
    repos: [
      ['cli-tools', false],
      ['dotfiles', true],
    ],
  },
];

const otherUserLogins = ['alice-dev', 'bob-codes', 'carol-eng', 'dave-ops', 'erin-ui', 'frank-qa', 'grace-docs', 'henry-sec', 'iris-design', 'jack-infra'];

/** Repositories owned by other people's personal accounts. */
const peopleRepos: readonly (readonly [login: string, name: string, isPrivate: boolean])[] = [
  ['alice-dev', 'dotfiles', false],
  ['bob-codes', 'tiny-http', false],
];

const genericBodies = [
  'Thanks for the context, this makes sense now.',
  'LGTM! Merging once CI is green.',
  'Can you clarify the expected behaviour here?',
  'Left some inline comments, nothing blocking.',
  'Good catch. Fixed in the latest commit.',
  'I can reproduce this on the latest main.',
  'Rebased and pushed, please take another look.',
];

const reviewCommentBodies = ['Could this be a named constant?', 'Nit: this branch can return early.', 'Please add a test for this case.', 'This looks off by one.'];

const reviewReplyBodies = ['Good point, I will change it.', 'That reads better, thanks.', 'I would keep it as is, the other callers rely on it.', 'Agreed, fixed in the next push.'];

const diffHunks = [
  '@@ -1,2 +1,2 @@\n-const limit = 10;\n+const MAX_LIMIT = 10;\n export { MAX_LIMIT };',
  '@@ -10,3 +10,4 @@\n function format(value: string) {\n-  return value.trim();\n+  const trimmed = value.trim();\n+  return trimmed.toLowerCase();\n }',
  '@@ -4,2 +4,3 @@\n export function load(id: string) {\n+  if (!id) return null;\n   return cache.get(id);',
];

const filePaths = ['src/index.ts', 'src/utils/format.ts', 'README.md', 'src/components/button.tsx'];

const issueTitles = [
  'Add new feature request',
  'Fix critical bug in authentication',
  'Update documentation for API changes',
  'Improve performance for large datasets',
  'Add support for TypeScript',
  'Fix memory leak in worker threads',
  'Enhancement: Better error handling',
  'Bug: Login form validation fails',
  'Feature request: Dark mode support',
  'Security: Update vulnerable dependencies',
];

const pullRequestTitles = [
  'feat: add user authentication system',
  'fix: resolve memory leak in data processing',
  'docs: update API documentation',
  'refactor: improve code organization',
  'test: add comprehensive unit tests',
  'chore: update dependencies to latest versions',
  'style: fix linting issues and formatting',
  'perf: optimize database queries',
  'ci: update GitHub Actions workflow',
  'security: patch known vulnerabilities',
];

const discussionTitles = ['How should we structure the plugin API?', 'Roadmap for the next quarter', 'Question about deployment best practices', 'Show and tell: what are you building?', 'Proposal: switch to a monorepo layout'];

const commitHeadlines = ['Initial commit', 'Add README.md', 'Update package.json', 'Fix typos in documentation', 'Bump version to 1.2.3', 'Hot fix for production issue', 'Add unit tests for core functions'];

const releasePhrases = ['Major release', 'Bug fixes and improvements', 'Beta release', 'New features', 'Patch release'];

const ciWorkflows = ['CI', 'Lint', 'Tests'];
const ciBranches = ['main', 'develop', 'release/1.4', 'chore/update-deps'];

/** Seeded CI threads sit on their own workflow and branch, so no run of one falls in another's time window. */
const seededCi = {
  one: { workflow: 'CI', branch: 'feat/login-form' },
  many: { workflow: 'Build', branch: 'main' },
  none: { workflow: 'Tests', branch: 'fix/flaky-sync' },
} as const;

/** Branches whose runs a pull request starts, so the app lists their threads in Your PRs. */
const PULL_REQUEST_CI_BRANCHES: ReadonlySet<string> = new Set([seededCi.one.branch]);

/** The head branch of the signed-in user's pull request that the seeded failed run belongs to. */
export const CI_PULL_REQUEST_BRANCH: string = seededCi.one.branch;
/** The head branch of the signed-in user's pull request that has a failed run and no notification of its own. */
export const CI_ONLY_BRANCH = 'feat/export-csv';
/** The head branch of the signed-in user's pull request whose workflows wait for approval and that has no notification at all. */
export const WAITING_ONLY_BRANCH = 'feat/dark-mode';

/** One workflow and branch per seeded title form, keyed by `<outcome>#<attempt>`. */
const seededCiForms: Record<string, { workflow: string; branch: string }> = {
  'succeeded#1': { workflow: 'Release', branch: 'release/2.0' },
  'failed at startup#1': { workflow: 'Deploy', branch: 'feat/deploy-config' },
  'cancelled#1': { workflow: 'Nightly', branch: 'chore/nightly-build' },
  'skipped#1': { workflow: 'Docs', branch: 'docs/update-readme' },
  'failed#2': { workflow: 'Integration', branch: 'fix/retry-upload' },
};

const workflowIds: Record<string, number> = { CI: 101, Lint: 102, Tests: 103, Build: 104, Release: 105, Deploy: 106, Nightly: 107, Docs: 108, Integration: 109, E2E: 110, Package: 111, Publish: 112 };

const commitMessages = [
  'Fix the settings loader\n\nThe loader read the file before the migration finished.',
  'Update dependencies\n\nBumps the lockfile and drops two unused packages.',
  'Add a retry to the sync job',
  'Refactor the inbox filters\n\nNo behavior change.',
];

function toIso(ms: number): string {
  return `${new Date(ms).toISOString().slice(0, 19)}Z`;
}

function hex40(r: Random): string {
  let value = '';
  for (let i = 0; i < 40; i += 1) {
    value += r.int(0, 15).toString(16);
  }
  return value;
}

function nextId(ctx: Context, prefix: string): string {
  ctx.idCounter += 1;
  return `${prefix}_kwDO${String(ctx.idCounter).padStart(6, '0')}`;
}

function ascendingTimes(r: Random, count: number, endMs: number): number[] {
  const times: number[] = [];
  let current = endMs;
  for (let i = 0; i < count; i += 1) {
    times.unshift(current);
    current -= r.int(10, 1500) * MINUTE_MS;
  }
  return times;
}

/** `count` times ending at `endMs`, each 2 to 30 seconds after the one before. */
function secondsApart(r: Random, count: number, endMs: number): number[] {
  const times: number[] = [];
  let current = endMs;
  for (let i = 0; i < count; i += 1) {
    times.unshift(current);
    current -= r.int(2, 30) * SECOND_MS;
  }
  return times;
}

function buildUser(login: string, id: number): MockAuthor & { id: number } {
  return { id, login, avatarUrl: mockAvatarUrl(login) };
}

function buildSimpleUser(login: string, id: number, type: 'User' | 'Organization'): SimpleUser {
  const api = `https://api.github.com/users/${login}`;
  return {
    login,
    id,
    node_id: `U_kgDO${id}`,
    avatar_url: mockAvatarUrl(login),
    gravatar_id: '',
    url: api,
    html_url: `https://github.com/${login}`,
    followers_url: `${api}/followers`,
    following_url: `${api}/following{/other_user}`,
    gists_url: `${api}/gists{/gist_id}`,
    starred_url: `${api}/starred{/owner}{/repo}`,
    subscriptions_url: `${api}/subscriptions`,
    organizations_url: `${api}/orgs`,
    repos_url: `${api}/repos`,
    events_url: `${api}/events{/privacy}`,
    received_events_url: `${api}/received_events`,
    type,
    site_admin: false,
  };
}

function buildRepository(owner: SimpleUser, name: string, id: number, isPrivate: boolean): Repository {
  const fullName = `${owner.login}/${name}`;
  const api = `https://api.github.com/repos/${fullName}`;
  return {
    id,
    node_id: `R_kgDO${id}`,
    name,
    full_name: fullName,
    owner,
    private: isPrivate,
    html_url: `https://github.com/${fullName}`,
    description: null,
    fork: false,
    url: api,
    archive_url: `${api}/{archive_format}{/ref}`,
    assignees_url: `${api}/assignees{/user}`,
    blobs_url: `${api}/git/blobs{/sha}`,
    branches_url: `${api}/branches{/branch}`,
    collaborators_url: `${api}/collaborators{/collaborator}`,
    comments_url: `${api}/comments{/number}`,
    commits_url: `${api}/commits{/sha}`,
    compare_url: `${api}/compare/{base}...{head}`,
    contents_url: `${api}/contents/{+path}`,
    contributors_url: `${api}/contributors`,
    deployments_url: `${api}/deployments`,
    downloads_url: `${api}/downloads`,
    events_url: `${api}/events`,
    forks_url: `${api}/forks`,
    git_commits_url: `${api}/git/commits{/sha}`,
    git_refs_url: `${api}/git/refs{/sha}`,
    git_tags_url: `${api}/git/tags{/sha}`,
    issue_comment_url: `${api}/issues/comments{/number}`,
    issue_events_url: `${api}/issues/events{/number}`,
    issues_url: `${api}/issues{/number}`,
    keys_url: `${api}/keys{/key_id}`,
    labels_url: `${api}/labels{/name}`,
    languages_url: `${api}/languages`,
    merges_url: `${api}/merges`,
    milestones_url: `${api}/milestones{/number}`,
    notifications_url: `${api}/notifications{?since,all,participating}`,
    pulls_url: `${api}/pulls{/number}`,
    releases_url: `${api}/releases{/id}`,
    stargazers_url: `${api}/stargazers`,
    statuses_url: `${api}/statuses/{sha}`,
    subscribers_url: `${api}/subscribers`,
    subscription_url: `${api}/subscription`,
    tags_url: `${api}/tags`,
    teams_url: `${api}/teams`,
    trees_url: `${api}/git/trees{/sha}`,
    hooks_url: `${api}/hooks`,
    default_branch: 'main',
  };
}

/** Repositories owned by the signed-in user's own account, so the inbox also holds threads outside any organization. */
const personalRepos: readonly (readonly [name: string, isPrivate: boolean])[] = [
  ['notes', true],
  ['side-project', false],
];

function buildRepositories(r: Random, login: string): Repository[] {
  const repos: Repository[] = [];
  orgs.forEach((org) => {
    const owner = buildSimpleUser(org.login, r.int(10_000_000, 99_999_999), 'Organization');
    org.repos.forEach(([name, isPrivate]) => {
      repos.push(buildRepository(owner, name, r.int(100_000_000, 999_999_999), isPrivate));
    });
  });
  const self = buildSimpleUser(login, r.int(10_000_000, 99_999_999), 'User');
  personalRepos.forEach(([name, isPrivate]) => {
    repos.push(buildRepository(self, name, r.int(100_000_000, 999_999_999), isPrivate));
  });
  peopleRepos.forEach(([owner, name, isPrivate]) => {
    repos.push(buildRepository(buildSimpleUser(owner, r.int(10_000_000, 99_999_999), 'User'), name, r.int(100_000_000, 999_999_999), isPrivate));
  });
  return repos;
}

function apiUrl(repo: Repository): string {
  return `https://api.github.com/repos/${repo.full_name}`;
}

function nextNumber(ctx: Context, repo: Repository): number {
  const current = ctx.numbers.get(repo.full_name) ?? ctx.r.int(1, 40);
  const next = current + ctx.r.int(1, 5);
  ctx.numbers.set(repo.full_name, next);
  return next;
}

function toAuthor(user: MockAuthor): MockAuthor {
  return { login: user.login, avatarUrl: user.avatarUrl, ...(user.isBot && { isBot: user.isBot }) };
}

function pickOther(ctx: Context): MockAuthor {
  return toAuthor(ctx.r.pick(ctx.users));
}

function selfAuthor(ctx: Context): MockAuthor {
  return { login: ctx.login, avatarUrl: mockAvatarUrl(ctx.login) };
}

function isMention(plan: ThreadPlan): boolean {
  return plan.reason === 'mention' || plan.reason === 'team_mention';
}

function mentionText(ctx: Context, plan: ThreadPlan): string | null {
  const { r } = ctx;
  if (plan.reason === 'mention') {
    return r.pick([
      `Hey @${ctx.login}, could you take a look at this?`,
      `@${ctx.login} I think this is in your area, thoughts?`,
      `Pinging @${ctx.login} for review.`,
      `@${ctx.login} does this match what you had in mind?`,
      `/cc @${ctx.login} you dealt with something similar before.`,
    ]);
  }
  if (plan.reason === 'team_mention') {
    const handle = `@${r.pick(ctx.teams)}`;
    return r.pick([`${handle} can someone verify this approach?`, `Reaching out to ${handle} for an opinion here.`, `${handle} please review the security implications.`]);
  }
  return null;
}

const SEPARATED_MENTION_COMMENTS = 5;

function minimumCommentCount(plan: ThreadPlan): number {
  if (plan.quoteReply) {
    return 2;
  }
  if (!isMention(plan)) {
    return 0;
  }
  if (plan.separatedMentions) {
    return SEPARATED_MENTION_COMMENTS;
  }
  return plan.mentionFollowup ? 2 : 1;
}

function mentionIndex(plan: ThreadPlan, count: number): number {
  return count - (plan.mentionFollowup ? 2 : 1);
}

function fillBodies(ctx: Context, plan: ThreadPlan, count: number, mentionAt: number | null): string[] {
  const bodies = Array.from({ length: count }, () => ctx.r.pick(genericBodies));
  const mention = mentionText(ctx, plan);
  if (mentionAt !== null && mention !== null) {
    bodies[mentionAt] = mention;
  }
  if (plan.separatedMentions) {
    bodies[0] = mentionText(ctx, plan) ?? bodies[0];
  }
  return bodies;
}

/** Whether the plan's mention goes in a comment. A just-opened plan has no comments, so its mention goes in the post. */
function mentionsInComments(plan: ThreadPlan): boolean {
  return isMention(plan) && !plan.justOpened;
}

/** The post's mention, for a just-opened mention plan. */
function postMention(ctx: Context, plan: ThreadPlan): string | null {
  return plan.justOpened ? mentionText(ctx, plan) : null;
}

const LONG_THREAD_COMMENTS = 60;
const LONG_THREAD_READ = 40;

function commentCount(ctx: Context, plan: ThreadPlan): number {
  if (plan.justOpened) {
    return 0;
  }
  if (plan.longThread) {
    return LONG_THREAD_COMMENTS;
  }
  if (plan.separatedMentions) {
    return SEPARATED_MENTION_COMMENTS;
  }
  if (plan.reviewState !== undefined) {
    return Math.max(2, minimumCommentCount(plan));
  }
  const minimum = minimumCommentCount(plan);
  if (minimum === 0 && ctx.r.chance(0.15)) {
    return 0;
  }
  return Math.max(minimum, ctx.r.int(1, 4));
}

const LONG_REVIEW_COMMENTS = 9;

/**
 * A review's inline comments as threads: each starts with the reviewer's comment, and other participants may reply to it
 * (same path and hunk, `replyTo` the starter). `mention` replaces the body of the comment in the middle, so a long review hides comments on both sides of it.
 */
function buildReviewComments(ctx: Context, reviewer: MockAuthor, createdAtMs: number, count: number, mention: string | null): MockReviewComment[] {
  const { r } = ctx;
  const mentionAt = mention === null ? -1 : Math.floor(count / 2);
  const comments: MockReviewComment[] = [];
  const add = (author: MockAuthor, bodies: readonly string[], thread: Pick<MockReviewComment, 'path' | 'diffHunk' | 'replyTo'>) => {
    const body = comments.length === mentionAt && mention !== null ? mention : r.pick(bodies);
    // A second apart, so the comments of a review keep their order.
    comments.push({ ...buildComment(ctx, paragraph(body), createdAtMs + comments.length * 1000, author), ...thread });
  };
  while (comments.length < count) {
    const path = r.pick(filePaths);
    const diffHunk = r.pick(diffHunks);
    add(reviewer, reviewCommentBodies, { path, diffHunk });
    const starter = comments[comments.length - 1];
    const replies = Math.min(r.int(0, 2), count - comments.length);
    for (let reply = 0; reply < replies; reply += 1) {
      add(pickOther(ctx), reviewReplyBodies, { path, diffHunk, replyTo: starter.id });
    }
  }
  return comments;
}

function buildComment(ctx: Context, { body, bodyHtml }: RenderedBody, createdAtMs: number, author: MockAuthor): MockComment {
  return { id: nextId(ctx, 'IC'), author, createdAt: toIso(createdAtMs), body, bodyHtml };
}

interface Timeline {
  items: MockTimelineItem[];
  createdAtMs: number;
  lastCommentBody: string | null;
}

type AttentionEvent = { type: 'review-requested'; reviewer: MockReviewRequest['reviewer'] } | { type: 'assigned' };

/** The review requests and assignments a plan's reason implies. */
function attentionEvents(ctx: Context, plan: ThreadPlan): AttentionEvent[] {
  if (plan.reason === 'assign') {
    return [{ type: 'assigned' }];
  }
  if (plan.alsoReviewRequested) {
    return [{ type: 'review-requested', reviewer: { kind: 'user', login: ctx.login } }];
  }
  if (plan.reason !== 'review_requested') {
    return [];
  }
  return (plan.reviewers ?? ['user']).map((reviewer) =>
    reviewer === 'user' || ctx.teams.length === 0 ? { type: 'review-requested', reviewer: { kind: 'user', login: ctx.login } } : { type: 'review-requested', reviewer: { kind: 'team', slug: ctx.teams[0] } }
  );
}

/** Comments, then the plan's review requests or assignments, then state events, all in time order and ending at `updatedMs`. */
function buildTimeline(ctx: Context, plan: ThreadPlan, updatedMs: number, allowReviews: boolean, events: readonly TimelineEvent[]): Timeline {
  const { r } = ctx;
  const count = commentCount(ctx, plan);
  const kinds: ('comment' | 'review')[] = Array.from({ length: count }, () => (allowReviews && r.chance(0.3) ? 'review' : 'comment'));
  if (count > 0) {
    kinds[count - 1] = 'comment';
  }
  if (plan.separatedMentions) {
    kinds[0] = 'comment';
  }
  if (isMention(plan) && plan.mentionFollowup) {
    kinds[count - 2] = plan.mentionInReview && allowReviews ? 'review' : 'comment';
  }
  if (plan.reviewState !== undefined && allowReviews) {
    kinds[0] = 'review';
  }
  const mentionAt = mentionsInComments(plan) ? mentionIndex(plan, count) : null;
  const bodies = fillBodies(ctx, plan, count, mentionAt);
  const rendered = bodies.map(paragraph);
  if (plan.quoteReply) {
    const exchange = quoteExchange();
    kinds[count - 2] = 'comment';
    rendered[count - 2] = exchange.quoted;
    rendered[count - 1] = exchange.reply;
  }
  const extras = attentionEvents(ctx, plan);
  const total = count + extras.length + events.filter((spec) => spec.withPrevious === undefined).length;
  // A just-opened thread gets one more time than it has items: the first is the opening, and the events follow within seconds.
  const opening = plan.justOpened ? secondsApart(r, total + 1, updatedMs) : null;
  const times = opening === null ? ascendingTimes(r, total, updatedMs) : opening.slice(1);

  const items: MockTimelineItem[] = kinds.map((kind, index) => {
    const author = pickOther(ctx);
    const mentionInReview = kind === 'review' && plan.mentionInReview === true && index === mentionAt;
    const comment = buildComment(ctx, mentionInReview ? paragraph(r.pick(genericBodies)) : rendered[index], times[index], author);
    if (kind === 'comment') {
      return { type: 'comment', ...comment };
    }
    const comments = buildReviewComments(ctx, author, times[index], mentionInReview ? LONG_REVIEW_COMMENTS : r.int(1, 4), mentionInReview ? bodies[index] : null);
    const state =
      plan.reviewState ??
      r.weighted<MockReviewState>([
        ['APPROVED', 4],
        ['CHANGES_REQUESTED', 2],
        ['COMMENTED', 3],
      ]);
    return { type: 'review', ...comment, state, comments };
  });

  extras.forEach((extra, index) => {
    const createdAt = toIso(times[count + index]);
    const id = nextId(ctx, 'EV');
    const actor = pickOther(ctx).login;
    items.push(extra.type === 'assigned' ? { type: 'assigned', id, actor, assignee: ctx.login, createdAt } : { type: 'review-requested', id, actor, reviewer: extra.reviewer, createdAt });
  });

  let slot = count + extras.length;
  let previous: MockStateEvent | null = null;
  for (const spec of events) {
    const stateReason = spec.stateReason === undefined ? {} : { stateReason: spec.stateReason };
    let event: MockStateEvent;
    if (spec.withPrevious !== undefined && previous !== null) {
      event = { id: `${previous.id}-${spec.event}`, event: spec.event, actor: previous.actor, ...stateReason, createdAt: previous.createdAt };
    } else {
      event = { id: nextId(ctx, 'EV'), event: spec.event, actor: pickOther(ctx).login, ...stateReason, createdAt: toIso(times[slot]) };
      slot += 1;
    }
    items.push({ type: 'event', ...event });
    previous = event;
  }

  return {
    items,
    createdAtMs: opening === null ? (times[0] ?? updatedMs) - r.int(60, 20_000) * MINUTE_MS : opening[0],
    lastCommentBody: count > 0 ? rendered[count - 1].body : null,
  };
}

function authorFor(ctx: Context, plan: ThreadPlan): MockAuthor {
  return plan.reason === 'author' ? selfAuthor(ctx) : pickOther(ctx);
}

/** GitHub points `latest_comment_url` at the subject itself while the post is the only entry, and at the newest comment after that. */
function latestCommentUrl(ctx: Context, plan: ThreadPlan, repo: Repository, subjectUrl: string, timeline: Timeline): string | null {
  if (plan.justOpened) {
    return subjectUrl;
  }
  return timeline.lastCommentBody === null ? null : `${apiUrl(repo)}/issues/comments/${ctx.r.int(100_000_000, 999_999_999)}`;
}

interface Built {
  title: string;
  subjectUrl: string | null;
  latestCommentUrl: string | null;
  conversation: MockConversation;
  latestCommentBody: string | null;
  /** Set for a CheckSuite thread: what its title names. */
  ci?: Pick<CiThread, 'workflow' | 'branch' | 'conclusion' | 'attempt' | 'form'>;
}

function buildIssue(ctx: Context, plan: ThreadPlan, repo: Repository, updatedMs: number): Built {
  const { r } = ctx;
  const number = nextNumber(ctx, repo);
  const title = r.pick(issueTitles);
  const closed = !plan.justOpened && (plan.issueClose !== undefined || plan.reason === 'state_change' || (plan.reason !== 'author' && r.chance(0.3)));
  const reopened = !closed && !plan.justOpened && r.chance(0.2);
  let stateReason: MockIssueStateReason | null = null;
  let events: TimelineEvent[] = [];
  if (closed) {
    const closeReason =
      plan.issueClose ??
      r.weighted<MockCloseReason>([
        ['COMPLETED', 3],
        ['NOT_PLANNED', 1],
      ]);
    stateReason = closeReason;
    events = [{ event: 'closed', stateReason: closeReason }];
  } else if (reopened) {
    stateReason = 'REOPENED';
    events = [{ event: 'closed', stateReason: 'COMPLETED' }, { event: 'reopened' }];
  }
  const timeline = buildTimeline(ctx, plan, updatedMs, false, events);
  const { body, bodyHtml } = issuePost(r, postMention(ctx, plan));
  const subjectUrl = `${apiUrl(repo)}/issues/${number}`;
  return {
    title,
    subjectUrl,
    latestCommentUrl: latestCommentUrl(ctx, plan, repo, subjectUrl, timeline),
    latestCommentBody: timeline.lastCommentBody,
    conversation: {
      kind: 'issue',
      title,
      number,
      state: closed ? 'CLOSED' : 'OPEN',
      stateReason,
      status: plan.issueDraft ? 'Draft' : null,
      htmlUrl: `${repo.html_url}/issues/${number}`,
      body,
      bodyHtml,
      author: authorFor(ctx, plan),
      createdAt: toIso(timeline.createdAtMs),
      timeline: timeline.items,
    },
  };
}

function pickOutcome(ctx: Context, plan: ThreadPlan): PullRequestOutcome {
  if (plan.outcome) {
    return plan.outcome;
  }
  if (plan.reason === 'review_requested' || plan.justOpened) {
    return 'open';
  }
  const entries: WeightedEntry<PullRequestOutcome>[] = [
    ['open', 45],
    ['draft', 8],
    ['merged-live', 12],
    ['merged-deleted', 18],
    ['closed', 17],
  ];
  if (plan.reason === 'state_change') {
    return ctx.r.weighted(entries.filter(([outcome]) => outcome !== 'open' && outcome !== 'draft'));
  }
  // The user deletes their own head branch after merging, so their merged pull requests keep it. One seeded plan covers a repository that deletes branches on merge.
  if (plan.reason === 'author') {
    return ctx.r.weighted(entries.filter(([outcome]) => outcome !== 'merged-deleted'));
  }
  return ctx.r.weighted(entries);
}

function buildPullRequest(ctx: Context, plan: ThreadPlan, repo: Repository, updatedMs: number): Built {
  const { r } = ctx;
  const number = nextNumber(ctx, repo);
  const title = r.pick(pullRequestTitles);
  const outcome = pickOutcome(ctx, plan);
  const merged = outcome === 'merged-live' || outcome === 'merged-deleted';
  let events: TimelineEvent[] = [];
  if (merged) {
    events = [{ event: 'merged' }, { event: 'closed', stateReason: 'COMPLETED', withPrevious: true }];
  } else if (outcome === 'closed') {
    events = [{ event: 'closed', stateReason: 'COMPLETED' }];
  } else if (outcome === 'open' && !plan.justOpened && r.chance(0.1)) {
    events = [{ event: 'closed', stateReason: 'COMPLETED' }, { event: 'reopened' }];
  }
  const timeline = buildTimeline(ctx, plan, updatedMs, true, events);
  const { body, bodyHtml } = pullRequestPost(r, postMention(ctx, plan));
  const subjectUrl = `${apiUrl(repo)}/pulls/${number}`;
  const headRefName = `${r.pick(['feat', 'fix', 'chore', 'docs'])}/${r.pick(['auth', 'cache', 'layout', 'deps', 'lint'])}-${number}`;
  const headRefOid = hex40(r);
  const headRef: MockHeadRef | null = outcome === 'merged-deleted' ? null : { id: nextId(ctx, 'REF'), name: headRefName, target: { oid: headRefOid }, refUpdateRule: null, rules: [] };
  let state: MockPullRequestConversation['state'] = 'OPEN';
  if (merged) {
    state = 'MERGED';
  } else if (outcome === 'closed') {
    state = 'CLOSED';
  }
  return {
    title,
    subjectUrl,
    latestCommentUrl: latestCommentUrl(ctx, plan, repo, subjectUrl, timeline),
    latestCommentBody: timeline.lastCommentBody,
    conversation: {
      kind: 'pullRequest',
      title,
      number,
      state,
      isDraft: outcome === 'draft',
      merged,
      htmlUrl: `${repo.html_url}/pull/${number}`,
      body,
      bodyHtml,
      author: authorFor(ctx, plan),
      createdAt: toIso(timeline.createdAtMs),
      headRefName,
      headRefOid,
      headRef,
      headRepository: { nameWithOwner: repo.full_name, viewerPermission: 'WRITE', defaultBranchRef: { name: 'main' } },
      timeline: timeline.items,
    },
  };
}

function buildDiscussion(ctx: Context, plan: ThreadPlan, repo: Repository, updatedMs: number): Built {
  const { r } = ctx;
  const number = nextNumber(ctx, repo);
  const title = r.pick(discussionTitles);
  const replyCounts: number[] = [];
  let total = 0;
  const wanted = commentCount(ctx, plan);
  while (total < wanted) {
    const replies = r.int(0, 4);
    replyCounts.push(replies);
    total += 1 + replies;
  }
  const mentionAt = mentionsInComments(plan) ? mentionIndex(plan, total) : null;
  const bodies = fillBodies(ctx, plan, total, mentionAt);
  const times = ascendingTimes(r, total, updatedMs);
  let cursor = 0;
  const comments: MockDiscussionComment[] = replyCounts.map((replyCount) => {
    const comment = buildComment(ctx, paragraph(bodies[cursor]), times[cursor], pickOther(ctx));
    cursor += 1;
    const replies: MockComment[] = [];
    for (let i = 0; i < replyCount; i += 1) {
      replies.push(buildComment(ctx, paragraph(bodies[cursor]), times[cursor], pickOther(ctx)));
      cursor += 1;
    }
    return { ...comment, replies };
  });
  const { body, bodyHtml } = discussionPost(r, postMention(ctx, plan));
  const createdAtMs = plan.justOpened ? updatedMs : (times[0] ?? updatedMs) - r.int(60, 20_000) * MINUTE_MS;
  return {
    title,
    subjectUrl: null,
    latestCommentUrl: null,
    latestCommentBody: total > 0 ? bodies[total - 1] : null,
    conversation: {
      kind: 'discussion',
      title,
      number,
      closed: !plan.justOpened && r.chance(0.15),
      htmlUrl: `${repo.html_url}/discussions/${number}`,
      body,
      bodyHtml,
      author: authorFor(ctx, plan),
      createdAt: toIso(createdAtMs),
      updatedAt: toIso(updatedMs),
      comments,
    },
  };
}

function buildCommit(ctx: Context, plan: ThreadPlan, repo: Repository, updatedMs: number): Built {
  const { r } = ctx;
  const oid = hex40(r);
  const title = r.pick(commitHeadlines);
  const count = Math.max(minimumCommentCount(plan), r.int(0, 3));
  const bodies = fillBodies(ctx, plan, count, isMention(plan) ? mentionIndex(plan, count) : null);
  const times = ascendingTimes(r, count, updatedMs);
  const messageBody = 'Follow-up to the previous change. See the linked issue for background.';
  return {
    title,
    subjectUrl: `${apiUrl(repo)}/commits/${oid}`,
    latestCommentUrl: count > 0 ? `${apiUrl(repo)}/comments/${r.int(100_000_000, 999_999_999)}` : null,
    latestCommentBody: null,
    conversation: {
      kind: 'commit',
      title,
      oid,
      htmlUrl: `${repo.html_url}/commit/${oid}`,
      messageHeadline: title,
      messageBody,
      messageBodyHtml: paragraphHtml(messageBody),
      author: pickOther(ctx),
      committedDate: toIso(updatedMs - r.int(60, 5000) * MINUTE_MS),
      comments: bodies.map((body, index) => buildComment(ctx, paragraph(body), times[index], pickOther(ctx))),
    },
  };
}

function buildRelease(ctx: Context, repo: Repository, updatedMs: number): Built {
  const { r } = ctx;
  const minor = (ctx.releases.get(repo.full_name) ?? 0) + 1;
  ctx.releases.set(repo.full_name, minor);
  const tagName = `v1.${minor}.0`;
  const id = r.int(100_000_000, 999_999_999);
  const name = `${tagName} - ${r.pick(releasePhrases)}`;
  return {
    title: name,
    subjectUrl: `${apiUrl(repo)}/releases/${id}`,
    latestCommentUrl: null,
    latestCommentBody: null,
    conversation: {
      kind: 'release',
      title: name,
      id,
      name,
      tagName,
      htmlUrl: `${repo.html_url}/releases/tag/${tagName}`,
      bodyHtml: `<h2>What's changed</h2><ul><li>${escapeHtml(r.pick(pullRequestTitles))}</li><li>${escapeHtml(r.pick(pullRequestTitles))}</li></ul><p>Full notes are in the <a href="${repo.html_url}/blob/main/CHANGELOG.md">changelog</a>.</p><pre><code>npm install widget-kit@latest</code></pre><table><thead><tr><th>Package</th><th>Version</th></tr></thead><tbody><tr><td>widget-kit</td><td>${escapeHtml(tagName)}</td></tr></tbody></table>`,
      author: pickOther(ctx),
      publishedAt: toIso(updatedMs),
      draft: false,
      prerelease: r.chance(0.2),
    },
  };
}

export function deployReviewTitle(requester: string): string {
  return `${requester} requested your review to deploy to an environment`;
}

function buildOther(ctx: Context, plan: ThreadPlan, repo: Repository): Built {
  const { r } = ctx;
  let title = 'Repository activity';
  let subjectUrl: string | null = null;
  let ci: Built['ci'];
  switch (plan.type) {
    case 'CheckSuite': {
      const random = { workflow: r.pick(ciWorkflows), branch: r.pick(ciBranches) };
      const outcome = plan.ciOutcome ?? 'failed';
      const attempt = plan.ciAttempt ?? 1;
      const form = outcome !== 'failed' || attempt > 1;
      const { workflow, branch } = form ? seededCiForms[`${outcome}#${attempt}`] : plan.ciRunMatch ? seededCi[plan.ciRunMatch] : random;
      title = `${workflow} workflow run${attempt > 1 ? `, Attempt #${attempt}` : ''} ${outcome} for ${branch} branch`;
      ci = { workflow, branch, conclusion: ciOutcomeConclusions[outcome], attempt, form };
      break;
    }
    case 'WorkflowRun':
      title = deployReviewTitle(otherUserLogins.find((name) => name !== ctx.login) ?? otherUserLogins[0]);
      break;
    case 'RepositoryVulnerabilityAlert':
      title = 'Potential security vulnerability found in a dependency';
      subjectUrl = `${apiUrl(repo)}/dependabot/alerts/${r.int(1, 40)}`;
      break;
    case 'RepositoryDependabotAlertsThread':
      title = 'Your repository has new Dependabot alerts';
      break;
    case 'RepositoryAdvisory':
      title = 'Example security advisory';
      break;
    case 'RepositoryInvitation':
      title = `Invitation to join ${repo.full_name}`;
      subjectUrl = `https://api.github.com/user/repository_invitations/${r.int(100_000_000, 999_999_999)}`;
      break;
    default:
      break;
  }
  return { title, subjectUrl, latestCommentUrl: null, latestCommentBody: null, conversation: { kind: 'none', title }, ci };
}

function buildSubject(ctx: Context, plan: ThreadPlan, repo: Repository, updatedMs: number): Built {
  switch (plan.type) {
    case 'Issue':
      return buildIssue(ctx, plan, repo, updatedMs);
    case 'PullRequest':
      return buildPullRequest(ctx, plan, repo, updatedMs);
    case 'Discussion':
      return buildDiscussion(ctx, plan, repo, updatedMs);
    case 'Commit':
      return buildCommit(ctx, plan, repo, updatedMs);
    case 'Release':
      return buildRelease(ctx, repo, updatedMs);
    default:
      return buildOther(ctx, plan, repo);
  }
}

function randomPlan(ctx: Context): ThreadPlan {
  const { r } = ctx;
  const entries = ctx.teams.length > 0 ? reasonWeights : reasonWeights.filter(([reason]) => reason !== 'team_mention');
  const reason = r.weighted(entries);
  const type = r.weighted(typeWeightsByReason[reason]);
  return { reason, type, mentionFollowup: isMention({ reason, type }) && r.chance(0.3) };
}

function resolvePlan(ctx: Context, index: number): ThreadPlan {
  const covered = coveragePlans[index];
  if (!covered) {
    return randomPlan(ctx);
  }
  if (covered.reason === 'team_mention' && ctx.teams.length === 0) {
    return { ...covered, reason: 'mention' };
  }
  return covered;
}

function itemTimes(conversation: MockConversation): number[] {
  if ('timeline' in conversation) {
    return conversation.timeline.map((item) => Date.parse(item.createdAt));
  }
  if ('comments' in conversation) {
    return conversation.comments.map((comment) => Date.parse(comment.createdAt));
  }
  return [];
}

/** A read time just after the older half of the conversation's distinct times, so the app has newer items to mark "New". Null when there is too little to split. */
function readPartWay(conversation: MockConversation): string | null {
  const times = [...new Set(itemTimes(conversation))].sort((a, b) => a - b);
  if (times.length < 2) {
    return null;
  }
  return toIso(times[Math.floor(times.length / 2) - 1] + 1000);
}

function pickRepository(ctx: Context, plan: ThreadPlan): Repository {
  const { owner } = plan;
  if (owner === undefined) {
    return ctx.r.pick(ctx.repos);
  }
  const pool = ctx.repos.filter((repo) => repo.owner.type === 'User' && (repo.owner.login === ctx.login) === (owner === 'self'));
  const picked = ctx.r.pick(pool);
  return plan.ownProject ? pool[0] : picked;
}

/** A read time between the mention and the plain comment after it, so only the plain comment is new. */
function readBetweenLastComments(conversation: MockConversation): string {
  if (conversation.kind !== 'issue' && conversation.kind !== 'pullRequest') {
    throw new Error('readAfterMention needs an issue or pull request');
  }
  const times = conversation.timeline.flatMap((item) => (item.type === 'comment' ? [Date.parse(item.createdAt)] : []));
  const [mention, followup] = times.slice(-2);
  return toIso(mention + Math.floor((followup - mention) / 2));
}

/** A read time between comment `count` and the one after it, so the comments after it are new. */
function readAfterComment(conversation: MockConversation, count: number): string {
  if (conversation.kind !== 'issue') {
    throw new Error('longThread needs an issue');
  }
  const times = conversation.timeline.flatMap((item) => (item.type === 'comment' ? [Date.parse(item.createdAt)] : []));
  const [before, after] = [times[count - 1], times[count]];
  return toIso(before + Math.floor((after - before) / 2));
}

function readState(ctx: Context, plan: ThreadPlan, index: number, conversation: MockConversation, updatedMs: number): { unread: boolean; lastReadAt: string | null } {
  if (plan.neverRead || plan.justOpened) {
    return { unread: true, lastReadAt: null };
  }
  if (plan.readAfterMention) {
    return { unread: true, lastReadAt: readBetweenLastComments(conversation) };
  }
  if (plan.longThread) {
    return { unread: true, lastReadAt: readAfterComment(conversation, LONG_THREAD_READ) };
  }
  const { r } = ctx;
  const unread = r.chance(UNREAD_PROBABILITY);
  const readBefore = !unread && r.chance(0.8) ? toIso(updatedMs - r.int(1, 7 * DAY_MINUTES) * MINUTE_MS) : null;
  return { unread, lastReadAt: unread && index % 2 === 0 ? readPartWay(conversation) : readBefore };
}

function buildThread(ctx: Context, index: number): MockThread {
  const { r } = ctx;
  const plan = resolvePlan(ctx, index);
  const repo = pickRepository(ctx, plan);
  const updatedMs = BASE_TIME_MS - r.int(1, 30 * DAY_MINUTES) * MINUTE_MS;
  const built = buildSubject(ctx, plan, repo, updatedMs);
  const id = String(2_000_000_000 + index * 1000 + r.int(0, 999));
  if (built.ci) {
    ctx.ciThreads.push({ threadId: id, repo, ...built.ci, outcome: plan.ciRunMatch ?? 'one', seeded: plan.ciRunMatch !== undefined });
  }
  const { unread, lastReadAt } = readState(ctx, plan, index, built.conversation, updatedMs);
  const url = `https://api.github.com/notifications/threads/${id}`;
  return {
    notification: {
      id,
      repository: repo,
      subject: {
        title: built.title,
        url: built.subjectUrl,
        latest_comment_url: built.latestCommentUrl,
        type: plan.type,
      },
      reason: plan.reason,
      unread,
      updated_at: toIso(updatedMs),
      last_read_at: lastReadAt,
      url,
      subscription_url: `${url}/subscription`,
    },
    conversation: built.conversation,
    latestCommentBody: built.latestCommentBody,
  };
}

/** Offsets the seed of the stream `addPullRequestActivity` draws from, so it never repeats the main stream. */
const PULL_REQUEST_ACTIVITY_SEED_OFFSET = 7919;
const pullRequestCommitHeadlines = ['Fix the failing test', 'Address review feedback', 'Update dependencies', 'Refactor the settings loader', 'Add a test for the empty state'];
const linkedIssueTitles = ['Settings page crashes on load', 'Downloads list does not refresh', 'Sign-in button is hard to find'];

/** A time `fraction` of the way from `startMs` to `endMs`, rounded to a second. */
function between(startMs: number, endMs: number, fraction: number): number {
  return Math.round((startMs + (endMs - startMs) * fraction) / SECOND_MS) * SECOND_MS;
}

/**
 * Adds commits, a force-push or a run of them, draft changes, and issue links to pull requests, and a team to some approvals.
 * It draws from its own random stream and its own ids, so every other part of the inbox stays the same for a seed.
 */
function addPullRequestActivity(r: Random, ctx: Context, threads: MockThread[]) {
  let idCounter = 0;
  const id = (prefix: string) => {
    idCounter += 1;
    return `${prefix}_kwDOpr${String(idCounter).padStart(6, '0')}`;
  };
  for (const { notification, conversation } of threads) {
    if (conversation.kind !== 'pullRequest') {
      continue;
    }
    const timeline = conversation.timeline;
    const startMs = Date.parse(conversation.createdAt);
    const firstMs = timeline.length > 0 ? Date.parse(timeline[0].createdAt) : Date.parse(notification.updated_at);
    const commit = (headline: string, createdAtMs: number): MockTimelineItem => {
      const abbreviatedOid = hex40(r).slice(0, 7);
      const commitAuthor = r.chance(0.15) ? { author: null, authorName: 'Build Bot' } : { author: conversation.author, authorName: conversation.author.login };
      return { type: 'commit', id: id('PRC'), abbreviatedOid, htmlUrl: `${notification.repository.html_url}/commit/${abbreviatedOid}`, headline, ...commitAuthor, createdAt: toIso(createdAtMs) };
    };
    const opening: MockTimelineItem[] = Array.from({ length: r.int(1, 3) }, (_, index) => commit(r.pick(pullRequestCommitHeadlines), between(startMs, firstMs, (index + 1) / 5)));
    if (r.chance(0.3)) {
      const number = conversation.number + r.int(1, 40);
      const nameWithOwner = notification.repository.full_name;
      const connected: MockLinkEvent & { type: 'connected' } = {
        type: 'connected',
        id: id('CE'),
        actor: conversation.author.login,
        linked: { kind: 'issue', number, title: r.pick(linkedIssueTitles), nameWithOwner, htmlUrl: `${notification.repository.html_url}/issues/${number}` },
        createdAt: toIso(between(startMs, firstMs, 0.8)),
      };
      opening.push(connected);
      // Chosen by the pull request number, not drawn, so it leaves the seeded stream and every other value alone.
      if (conversation.number % 2 === 0) {
        opening.push({ ...connected, type: 'disconnected', id: `${connected.id}_undo`, createdAt: toIso(between(startMs, firstMs, 0.85)) });
      }
    }
    if (conversation.isDraft) {
      opening.push({ type: 'converted-to-draft', id: id('CTD'), actor: conversation.author.login, createdAt: toIso(between(startMs, firstMs, 0.9)) });
    } else if (r.chance(0.2)) {
      opening.push({ type: 'ready-for-review', id: id('RFR'), actor: conversation.author.login, createdAt: toIso(between(startMs, firstMs, 0.9)) });
    }

    const later = new Map<number, MockTimelineItem[]>();
    const approvals = timeline.flatMap((item, index) => (item.type === 'review' && item.state === 'APPROVED' ? [index] : []));
    for (const index of approvals) {
      const review = timeline[index];
      if (review.type === 'review' && ctx.teams.length > 0 && notification.repository.owner.type === 'Organization' && r.chance(0.5)) {
        review.onBehalfOf = [ctx.teams[0]];
      }
    }
    // A merge commit after the first approval, dated before it, as when the author merges the base branch in.
    if (approvals.length > 0 && conversation.merged) {
      const approvedMs = Date.parse(timeline[approvals[0]].createdAt);
      later.set(approvals[0] + 1, [commit('Merge main and resolve conflicts', approvedMs - r.int(10, 600) * MINUTE_MS)]);
    } else if (timeline.length > 1 && r.chance(0.3)) {
      const index = r.int(1, timeline.length - 1);
      const previousMs = Date.parse(timeline[index - 1].createdAt);
      const nextMs = Date.parse(timeline[index].createdAt);
      const push: MockTimelineItem & { type: 'force-pushed' } = {
        type: 'force-pushed',
        id: id('FP'),
        actor: conversation.author.login,
        refName: conversation.headRefName,
        beforeOid: hex40(r).slice(0, 7),
        afterOid: hex40(r).slice(0, 7),
        createdAt: toIso(between(previousMs, nextMs, 0.5)),
      };
      // Even-numbered pull requests were pushed several times in a row, each push starting at the commit the one before it left.
      // The number decides it and gives the extra hashes, so no random draw moves.
      const pushes = [push];
      if (conversation.number % 2 === 0) {
        const own = createRandom(conversation.number);
        for (let earlier = 1; earlier <= 3; earlier += 1) {
          pushes.unshift({ ...push, id: `${push.id}_${earlier}`, beforeOid: hex40(own).slice(0, 7), afterOid: pushes[0].beforeOid, createdAt: toIso(between(previousMs, nextMs, 0.5 - earlier / 10)) });
        }
      }
      later.set(index, pushes);
    }

    conversation.timeline = [...opening, ...timeline.flatMap((item, index) => [...(later.get(index) ?? []), item])];
    conversation.timeline.push(...(later.get(timeline.length) ?? []));
    markHeadCommit(conversation);
    markCommitChecks(conversation.number, conversation.timeline);
  }
}

/** Names the last commit after the head hash. It replaces the drawn hash, so no random draw moves. */
function markHeadCommit(conversation: MockPullRequestConversation) {
  const last = conversation.timeline.filter((item) => item.type === 'commit').at(-1);
  if (last !== undefined) {
    const abbreviatedOid = conversation.headRefOid.slice(0, 7);
    last.htmlUrl = last.htmlUrl.replace(last.abbreviatedOid, abbreviatedOid);
    last.abbreviatedOid = abbreviatedOid;
  }
}

/**
 * Gives a pull request's commits a mix of check results, chosen by the pull request number so no random draw moves.
 * Number 0 mod 3: the earlier commits fail and the last passes. 1 mod 3: all pass, but a pending last commit when there are several. 2 mod 3: the first commit has no checks and the rest pass.
 */
function markCommitChecks(number: number, timeline: MockTimelineItem[]) {
  const commits = timeline.filter((item) => item.type === 'commit');
  commits.forEach((item, index) => {
    const isLast = index === commits.length - 1;
    switch (number % 3) {
      case 0:
        item.checkState = isLast ? 'SUCCESS' : 'FAILURE';
        break;
      case 1:
        item.checkState = isLast && commits.length > 1 ? 'PENDING' : 'SUCCESS';
        break;
      default:
        item.checkState = index === 0 ? undefined : 'SUCCESS';
    }
  });
}

/** Offsets the seed of the stream `addConversationEvents` draws from, so it never repeats another stream. */
const CONVERSATION_EVENTS_SEED_OFFSET = 104_729;
const mockLabels = ['bug', 'enhancement', 'good first issue', 'needs triage', 'documentation'];
const mockMilestones = ['v1.0', 'v1.1', 'Next release'];
const renamedTitleSuffixes = ['(draft)', 'on slow networks', 'after update'];

/**
 * Adds label, milestone, title, base-branch, unassignment, removed-request, and dismissed-review events.
 * It draws from its own random stream and its own ids, so every other part of the inbox stays the same for a seed.
 */
function addConversationEvents(r: Random, threads: MockThread[]) {
  let idCounter = 0;
  const id = (prefix: string) => {
    idCounter += 1;
    return `${prefix}_kwDOev${String(idCounter).padStart(6, '0')}`;
  };
  for (const { conversation } of threads) {
    if (conversation.kind !== 'issue' && conversation.kind !== 'pullRequest') {
      continue;
    }
    const actor = conversation.author.login;
    const timeline = conversation.timeline;
    const startMs = Date.parse(conversation.createdAt);
    const firstMs = timeline.length > 0 ? Date.parse(timeline[0].createdAt) : startMs + 60 * MINUTE_MS;
    const opening: MockTimelineItem[] = [];
    const at = (fraction: number) => toIso(between(startMs, firstMs, fraction));
    if (r.chance(0.4)) {
      const labeled: MockLabelChange & { type: 'labeled' } = { type: 'labeled', id: id('LE'), actor, label: r.pick(mockLabels), createdAt: at(0.3) };
      opening.push(labeled);
      // Chosen by the number, not drawn, so it leaves the seeded stream and every other value alone.
      if (conversation.number % 3 === 0) {
        opening.push({ ...labeled, type: 'unlabeled', id: `${labeled.id}_undo`, createdAt: at(0.4) });
      }
    }
    if (r.chance(0.15)) {
      const milestoned: MockMilestoneChange & { type: 'milestoned' } = { type: 'milestoned', id: id('ME'), actor, title: r.pick(mockMilestones), createdAt: at(0.5) };
      opening.push(milestoned);
      if (conversation.number % 2 === 0) {
        opening.push({ ...milestoned, type: 'demilestoned', id: `${milestoned.id}_undo`, createdAt: at(0.6) });
      }
    }

    const after = new Map<number, MockTimelineItem>();
    timeline.forEach((item, index) => {
      const nextMs = index + 1 < timeline.length ? Date.parse(timeline[index + 1].createdAt) : Date.parse(item.createdAt) + 60 * MINUTE_MS;
      const createdAt = toIso(between(Date.parse(item.createdAt), nextMs, 0.5));
      if (item.type === 'assigned' && r.chance(0.5)) {
        after.set(index, { type: 'unassigned', id: id('UA'), actor: item.actor, assignee: item.assignee, createdAt });
      } else if (item.type === 'review-requested' && r.chance(0.3)) {
        after.set(index, { type: 'review-request-removed', id: id('RR'), actor: item.actor, reviewer: item.reviewer, createdAt });
      } else if (item.type === 'review' && item.state === 'CHANGES_REQUESTED' && r.chance(0.5) && item.author !== null) {
        item.dismissed = true;
        // Half the dismissals carry a reason. The rest are a push that made the review stale. This draws the same random numbers as before, so the rest of the inbox does not change.
        const hasReason = r.chance(0.5);
        const oid = Array.from(item.id, (char) => char.charCodeAt(0).toString(16))
          .join('')
          .slice(-7);
        const staleCommit = hasReason ? null : { abbreviatedOid: oid, headline: referenceCommitHeadlines[index % referenceCommitHeadlines.length], htmlUrl: `${conversation.htmlUrl}/commit/${oid}` };
        after.set(index, {
          type: 'review-dismissed',
          id: id('RD'),
          actor,
          reviewId: item.id,
          previousReviewState: item.state,
          reviewAuthor: item.author.login,
          reviewUrl: `${conversation.htmlUrl}#pullrequestreview-${item.id}`,
          staleCommit,
          message: hasReason ? 'The requested changes were made.' : null,
          createdAt,
        });
      }
    });
    if (timeline.length > 1 && r.chance(0.15)) {
      const index = r.int(0, timeline.length - 2);
      if (!after.has(index)) {
        const previousTitle = conversation.title;
        after.set(index, {
          type: 'renamed-title',
          id: id('RT'),
          actor,
          previousTitle,
          currentTitle: `${previousTitle} ${r.pick(renamedTitleSuffixes)}`,
          createdAt: toIso(between(Date.parse(timeline[index].createdAt), Date.parse(timeline[index + 1].createdAt), 0.5)),
        });
      }
    }
    if (conversation.kind === 'pullRequest' && timeline.length > 1 && r.chance(0.1)) {
      const index = r.int(0, timeline.length - 2);
      if (!after.has(index)) {
        after.set(index, { type: 'base-ref-changed', id: id('BR'), actor, previousRef: 'main', currentRef: 'release', createdAt: toIso(between(Date.parse(timeline[index].createdAt), Date.parse(timeline[index + 1].createdAt), 0.5)) });
      }
    }
    conversation.timeline = [...opening, ...timeline.flatMap((item, index) => [item, ...(after.has(index) ? [after.get(index) as MockTimelineItem] : [])])];
  }
}

/** Offsets the seed of the stream `addReferences` draws from, so it never repeats another stream. */
const REFERENCES_SEED_OFFSET = 15_485_863;
const referenceTitles = ['Track the sign-in redesign', 'Bump the build tooling', 'Collect the settings follow-ups', 'Cache the download list'];
const referenceCommitHeadlines = ['Handle the empty state', 'Rename the settings helper', 'Fix the stale download count', 'Add the missing alt text'];
const OTHER_REPOSITORY = 'mock-org/shared-lib';

/** The state of a mentioning issue or pull request. Chosen by its number, not drawn, so it leaves the seeded stream alone. */
function referenceState(kind: MockLinked['kind'], number: number): Pick<MockLinked, 'state' | 'stateReason'> {
  if (number % 3 === 0) {
    return {};
  }
  if (kind === 'pullRequest') {
    return { state: number % 3 === 1 ? 'MERGED' : 'CLOSED' };
  }
  return { state: 'CLOSED', stateReason: number % 3 === 1 ? 'COMPLETED' : 'NOT_PLANNED' };
}

/**
 * Adds mentions from other issues, pull requests, and commits, some from another repository.
 * It draws from its own random stream and its own ids, so every other part of the inbox stays the same for a seed.
 */
function addReferences(r: Random, threads: MockThread[]) {
  let idCounter = 0;
  const id = (prefix: string) => {
    idCounter += 1;
    return `${prefix}_kwDOrf${String(idCounter).padStart(6, '0')}`;
  };
  for (const { notification, conversation } of threads) {
    if (conversation.kind !== 'issue' && conversation.kind !== 'pullRequest') {
      continue;
    }
    const { timeline } = conversation;
    const startMs = Date.parse(conversation.createdAt);
    const slotMs = (index: number) => {
      const from = index < 0 ? startMs : Date.parse(timeline[index].createdAt);
      const to = index + 1 < timeline.length ? Date.parse(timeline[index + 1].createdAt) : from + 60 * MINUTE_MS;
      return between(from, to, 0.5);
    };
    const after = new Map<number, MockTimelineItem[]>();
    const place = (item: MockTimelineItem, index: number) => after.set(index, [...(after.get(index) ?? []), item]);
    const actor = conversation.author.login;
    if (r.chance(0.35)) {
      const index = r.int(-1, timeline.length - 1);
      const crossRepository = r.chance(0.3);
      const number = conversation.number + r.int(1, 40);
      const kind = r.chance(0.5) ? 'issue' : 'pullRequest';
      const nameWithOwner = crossRepository ? OTHER_REPOSITORY : notification.repository.full_name;
      const htmlUrl = `https://github.com/${nameWithOwner}/${kind === 'issue' ? 'issues' : 'pull'}/${number}`;
      place(
        {
          type: 'cross-referenced',
          id: id('XR'),
          actor,
          source: { kind, number, title: r.pick(referenceTitles), nameWithOwner, htmlUrl, ...referenceState(kind, number) },
          isCrossRepository: crossRepository,
          // Only a pull request can close an issue. Chosen by the kinds and number, not drawn, so it leaves the seeded stream alone.
          willCloseTarget: conversation.kind === 'issue' && kind === 'pullRequest' && number % 2 === 0,
          createdAt: toIso(slotMs(index)),
        },
        index
      );
    }
    if (r.chance(0.35)) {
      const index = r.int(-1, timeline.length - 1);
      const crossRepository = r.chance(0.3);
      const abbreviatedOid = hex40(r).slice(0, 7);
      const nameWithOwner = crossRepository ? OTHER_REPOSITORY : notification.repository.full_name;
      place(
        {
          type: 'referenced',
          id: id('RE'),
          actor,
          abbreviatedOid,
          headline: r.pick(referenceCommitHeadlines),
          htmlUrl: `https://github.com/${nameWithOwner}/commit/${abbreviatedOid}`,
          nameWithOwner,
          isCrossRepository: crossRepository,
          author: conversation.author,
          authorName: conversation.author.login,
          createdAt: toIso(slotMs(index) + SECOND_MS),
        },
        index
      );
    }
    conversation.timeline = [...(after.get(-1) ?? []), ...timeline.flatMap((item, index) => [item, ...(after.get(index) ?? [])])];
  }
}

/** Offsets the seed of the stream `addLifecycleEvents` draws from, so it never repeats another stream. */
const LIFECYCLE_EVENTS_SEED_OFFSET = 32_452_843;
const lockReasons: MockLock['lockReason'][] = ['OFF_TOPIC', 'RESOLVED', 'SPAM', 'TOO_HEATED', null];
const autoMergeTypes = ['auto-merge-enabled', 'auto-squash-enabled', 'auto-rebase-enabled'] as const;
const autoMergeDisabledReasons = ['A new commit was pushed.', null];

/**
 * Adds branch deletion and restore, lock and unlock, auto-merge, transfer, and pin events.
 * It draws from its own random stream and its own ids, so every other part of the inbox stays the same for a seed.
 */
function addLifecycleEvents(r: Random, threads: MockThread[]) {
  let idCounter = 0;
  const id = (prefix: string) => {
    idCounter += 1;
    return `${prefix}_kwDOlc${String(idCounter).padStart(6, '0')}`;
  };
  for (const { conversation } of threads) {
    if (conversation.kind !== 'issue' && conversation.kind !== 'pullRequest') {
      continue;
    }
    const { timeline } = conversation;
    const startMs = Date.parse(conversation.createdAt);
    const after = new Map<number, MockTimelineItem[]>();
    /** Puts a run of events in one slot of the timeline, a second apart, so a pair like delete and restore keeps its order. */
    const placeRun = (index: number, build: (at: (step: number) => string) => MockTimelineItem[]) => {
      const from = index < 0 ? startMs : Date.parse(timeline[index].createdAt);
      const to = index + 1 < timeline.length ? Date.parse(timeline[index + 1].createdAt) : from + 60 * MINUTE_MS;
      const base = between(from, to, 0.5);
      after.set(index, [...(after.get(index) ?? []), ...build((step) => toIso(base + step * SECOND_MS))]);
    };
    const slot = () => r.int(-1, timeline.length - 1);
    const actor = conversation.author.login;
    if (r.chance(0.15)) {
      const lockReason = r.pick(lockReasons);
      const unlock = r.chance(0.3);
      placeRun(slot(), (at) => [{ type: 'locked', id: id('LK'), actor, lockReason, createdAt: at(0) }, ...(unlock ? [{ type: 'unlocked' as const, id: id('UL'), actor, createdAt: at(1) }] : [])]);
    }
    if (conversation.kind === 'pullRequest') {
      const { headRefName } = conversation;
      if (conversation.state !== 'OPEN' && r.chance(0.35)) {
        const restore = r.chance(0.3);
        placeRun(slot(), (at) => [{ type: 'head-ref-deleted', id: id('HD'), actor, refName: headRefName, createdAt: at(0) }, ...(restore ? [{ type: 'head-ref-restored' as const, id: id('HR'), actor, refName: headRefName, createdAt: at(1) }] : [])]);
      }
      if (r.chance(0.25)) {
        const enabled = r.pick(autoMergeTypes);
        const disable = r.chance(0.4);
        const reason = r.pick(autoMergeDisabledReasons);
        placeRun(slot(), (at) => [{ type: enabled, id: id('AM'), actor, createdAt: at(0) }, ...(disable ? [{ type: 'auto-merge-disabled' as const, id: id('AD'), actor, reason, createdAt: at(1) }] : [])]);
      }
    } else {
      if (r.chance(0.12)) {
        const fromRepository = r.chance(0.8) ? OTHER_REPOSITORY : null;
        placeRun(slot(), (at) => [{ type: 'transferred', id: id('TR'), actor, fromRepository, createdAt: at(0) }]);
      }
      if (r.chance(0.15)) {
        const unpin = r.chance(0.3);
        placeRun(slot(), (at) => [{ type: 'pinned', id: id('PN'), actor, createdAt: at(0) }, ...(unpin ? [{ type: 'unpinned' as const, id: id('UP'), actor, createdAt: at(1) }] : [])]);
      }
    }
    conversation.timeline = [...(after.get(-1) ?? []), ...timeline.flatMap((item, index) => [item, ...(after.get(index) ?? [])])];
  }
}

/** Offsets the seed of the stream `addDuplicatesAndDetails` draws from, so it never repeats another stream. */
const DUPLICATES_SEED_OFFSET = 49_979_687;
const mergeRefNames = ['main', 'main', 'release/2.x'];
const duplicateTitles = ['Sign-in fails on slow networks', 'Download list shows a stale count', 'Settings page loses the selected tab', 'Crash when the inbox is empty'];

/**
 * Adds duplicate marks, and the closer, duplicate target, merge commit, and merged branch of existing state events.
 * It draws from its own random stream and its own ids, so every other part of the inbox stays the same for a seed.
 */
function addDuplicatesAndDetails(r: Random, threads: MockThread[]) {
  let idCounter = 0;
  const id = (prefix: string) => {
    idCounter += 1;
    return `${prefix}_kwDOdp${String(idCounter).padStart(6, '0')}`;
  };
  for (const { notification, conversation } of threads) {
    if (conversation.kind !== 'issue' && conversation.kind !== 'pullRequest') {
      continue;
    }
    const sameRepository = notification.repository.full_name;
    const linkedIssue = (kind: MockLinked['kind'], crossRepository: boolean): MockLinked => {
      const number = conversation.number + r.int(1, 40);
      const nameWithOwner = crossRepository ? OTHER_REPOSITORY : sameRepository;
      return { kind, number, title: r.pick(duplicateTitles), nameWithOwner, htmlUrl: `https://github.com/${nameWithOwner}/${kind === 'issue' ? 'issues' : 'pull'}/${number}` };
    };
    const commitRef = (crossRepository: boolean): MockCommitRef => {
      const abbreviatedOid = hex40(r).slice(0, 7);
      const nameWithOwner = crossRepository ? OTHER_REPOSITORY : sameRepository;
      return { abbreviatedOid, headline: r.pick(referenceCommitHeadlines), htmlUrl: `https://github.com/${nameWithOwner}/commit/${abbreviatedOid}`, nameWithOwner };
    };
    for (const item of conversation.timeline) {
      if (item.type !== 'event') {
        continue;
      }
      if (item.event === 'merged') {
        item.mergeRefName = r.pick(mergeRefNames);
        if (r.chance(0.9)) {
          item.mergeCommit = commitRef(false);
        }
      } else if (item.event === 'closed' && conversation.kind === 'issue') {
        if (item.stateReason === 'DUPLICATE') {
          item.duplicateOf = linkedIssue('issue', r.chance(0.2));
        } else if (item.stateReason === 'COMPLETED' && r.chance(0.6)) {
          const crossRepository = r.chance(0.2);
          item.closer = r.chance(0.5) ? { kind: 'pullRequest', linked: linkedIssue('pullRequest', crossRepository) } : { kind: 'commit', ...commitRef(crossRepository) };
        }
      }
    }

    if (r.chance(0.15)) {
      const timeline = conversation.timeline;
      const index = r.int(-1, timeline.length - 1);
      const from = index < 0 ? Date.parse(conversation.createdAt) : Date.parse(timeline[index].createdAt);
      const to = index + 1 < timeline.length ? Date.parse(timeline[index + 1].createdAt) : from + 60 * MINUTE_MS;
      const base = between(from, to, 0.5);
      const side = r.chance(0.6) ? 'duplicate' : 'canonical';
      const crossRepository = r.chance(0.3);
      const other = linkedIssue(conversation.kind, crossRepository);
      const actor = conversation.author.login;
      const unmark = r.chance(0.3);
      const marked: MockConversationOnlyItem = { type: 'marked-as-duplicate', id: id('MD'), actor, side, other, isCrossRepository: crossRepository, createdAt: toIso(base) };
      const run: MockConversationOnlyItem[] = unmark ? [marked, { ...marked, type: 'unmarked-as-duplicate', id: id('UD'), createdAt: toIso(base + SECOND_MS) }] : [marked];
      conversation.timeline = [...timeline.slice(0, index + 1), ...run, ...timeline.slice(index + 1)];
    }
  }
}

/** Offsets the seed of the stream `addMinimizedComments` draws from, so it never repeats another stream. */
const MINIMIZED_SEED_OFFSET = 86_028_121;
/** GitHub's documented `minimizedReason` values, and `null` for a comment minimized with no reason. */
const minimizedReasons: readonly (string | null)[] = ['off-topic', 'spam', 'abuse', 'outdated', 'resolved', 'duplicate', 'low-quality', null];

/**
 * Marks some comments and reviews as minimized, each with a reason or none.
 * It draws from its own random stream, so every other part of the inbox stays the same for a seed.
 */
function addMinimizedComments(r: Random, threads: MockThread[]) {
  const maybeMinimize = (comment: MockComment, probability: number) => {
    if (r.chance(probability)) {
      comment.minimized = { reason: r.pick(minimizedReasons) };
    }
  };
  for (const { conversation } of threads) {
    switch (conversation.kind) {
      case 'issue':
      case 'pullRequest':
        for (const item of conversation.timeline) {
          if (item.type === 'comment') {
            maybeMinimize(item, 0.08);
          } else if (item.type === 'review') {
            maybeMinimize(item, 0.12);
            item.comments.forEach((comment) => maybeMinimize(comment, 0.08));
          }
        }
        break;
      case 'discussion':
        for (const comment of conversation.comments) {
          maybeMinimize(comment, 0.08);
          comment.replies.forEach((reply) => maybeMinimize(reply, 0.08));
        }
        break;
      case 'commit':
        conversation.comments.forEach((comment) => maybeMinimize(comment, 0.08));
        break;
      case 'release':
        break;
    }
  }
}

/** Offsets the seed of the stream `addProjectEvents` draws from, so it never repeats another stream. */
const PROJECTS_SEED_OFFSET = 122_949_829;
const projects = [
  { title: 'Roadmap', url: 'https://github.com/orgs/mock-org/projects/1' },
  { title: 'Sprint board', url: 'https://github.com/orgs/mock-org/projects/2' },
];
const projectStatuses = ['Todo', 'In Progress', 'In Review', 'Done'];

/**
 * Adds Projects (v2) events: an item added to a project, moved between statuses, and removed again, and an issue converted from a draft.
 * It draws from its own random stream and its own ids, so every other part of the inbox stays the same for a seed.
 */
function addProjectEvents(r: Random, threads: MockThread[]) {
  let idCounter = 0;
  const id = (prefix: string) => {
    idCounter += 1;
    return `${prefix}_kwDOpj${String(idCounter).padStart(6, '0')}`;
  };
  for (const { conversation } of threads) {
    if (conversation.kind !== 'issue' && conversation.kind !== 'pullRequest') {
      continue;
    }
    if (!r.chance(0.25)) {
      continue;
    }
    const { timeline } = conversation;
    const index = r.int(-1, timeline.length - 1);
    const lower = index < 0 ? Date.parse(conversation.createdAt) : Date.parse(timeline[index].createdAt);
    const upper = index + 1 < timeline.length ? Date.parse(timeline[index + 1].createdAt) : lower + 60 * MINUTE_MS;
    const base = between(lower, upper, 0.5);
    const actor = conversation.author.login;
    const project = r.pick(projects);
    const common = { actor, projectTitle: project.title, projectUrl: project.url };
    const [previousStatus, status] = r.pick([
      [projectStatuses[0], projectStatuses[1]],
      [projectStatuses[1], projectStatuses[2]],
      [projectStatuses[2], projectStatuses[3]],
    ]);
    const first: MockConversationOnlyItem =
      conversation.kind === 'issue' && r.chance(0.4) ? { type: 'converted-from-draft', id: id('CD'), ...common, createdAt: toIso(base) } : { type: 'added-to-project', id: id('AP'), ...common, createdAt: toIso(base) };
    const run: MockConversationOnlyItem[] = [first, { type: 'project-status-changed', id: id('PS'), ...common, previousStatus, status, createdAt: toIso(base + SECOND_MS) }];
    if (r.chance(0.3)) {
      run.push({ type: 'removed-from-project', id: id('RP'), ...common, createdAt: toIso(base + 2 * SECOND_MS) });
    }
    conversation.timeline = [...timeline.slice(0, index + 1), ...run, ...timeline.slice(index + 1)];
  }
}

/** Offsets the seed of the stream `addIssueStructureEvents` draws from, so it never repeats another stream. */
const ISSUE_STRUCTURE_SEED_OFFSET = 179_424_673;
const issueTypes = ['Bug', 'Feature', 'Task'];
const issueFields: readonly { name: string; kind: MockIssueFieldKind; values: readonly string[] }[] = [
  { name: 'Priority', kind: 'IssueFieldSingleSelect', values: ['Low', 'Medium', 'High'] },
  { name: 'Platforms', kind: 'IssueFieldMultiSelect', values: ['macOS', 'macOS, Linux', 'Windows, Linux'] },
  { name: 'Estimate', kind: 'IssueFieldNumber', values: ['3', '5', '8'] },
  { name: 'Target date', kind: 'IssueFieldDate', values: ['2026-12-15', '2027-01-31'] },
  { name: 'Owner team', kind: 'IssueFieldText', values: ['Platform', 'Growth'] },
];

/**
 * Adds issue structure events to issues: a parent issue, a sub-issue, an issue type, and an issue field, each added and sometimes removed or changed.
 * It draws from its own random stream and its own ids, so every other part of the inbox stays the same for a seed.
 */
function addIssueStructureEvents(r: Random, threads: MockThread[]) {
  let idCounter = 0;
  const id = (prefix: string) => {
    idCounter += 1;
    return `${prefix}_kwDOis${String(idCounter).padStart(6, '0')}`;
  };
  for (const { notification, conversation } of threads) {
    if (conversation.kind !== 'issue') {
      continue;
    }
    const sameRepository = notification.repository.full_name;
    const actor = conversation.author.login;
    const related = (): MockLinked => {
      const number = conversation.number + r.int(1, 40);
      const nameWithOwner = r.chance(0.2) ? OTHER_REPOSITORY : sameRepository;
      return { kind: 'issue', number, title: r.pick(duplicateTitles), nameWithOwner, htmlUrl: `https://github.com/${nameWithOwner}/issues/${number}` };
    };
    const runs: MockConversationOnlyItem[][] = [];
    if (r.chance(0.2)) {
      const linked = related();
      const added: MockConversationOnlyItem = { type: 'parent-issue-added', id: id('PA'), actor, related: linked, createdAt: '' };
      runs.push(r.chance(0.3) ? [added, { ...added, type: 'parent-issue-removed', id: id('PR'), createdAt: '' }] : [added]);
    }
    if (r.chance(0.2)) {
      const linked = related();
      const added: MockConversationOnlyItem = { type: 'sub-issue-added', id: id('SA'), actor, related: linked, createdAt: '' };
      runs.push(r.chance(0.3) ? [added, { ...added, type: 'sub-issue-removed', id: id('SR'), createdAt: '' }] : [added]);
    }
    if (r.chance(0.2)) {
      const first = r.pick(issueTypes);
      const second = r.pick(issueTypes.filter((type) => type !== first));
      const added: MockConversationOnlyItem = { type: 'issue-type-added', id: id('TA'), actor, issueType: first, previousIssueType: null, createdAt: '' };
      const followUp = r.pick(['changed', 'removed', 'none'] as const);
      if (followUp === 'changed') {
        runs.push([added, { type: 'issue-type-changed', id: id('TC'), actor, issueType: second, previousIssueType: first, createdAt: '' }]);
      } else if (followUp === 'removed') {
        runs.push([added, { type: 'issue-type-removed', id: id('TR'), actor, issueType: first, previousIssueType: null, createdAt: '' }]);
      } else {
        runs.push([added]);
      }
    }
    if (r.chance(0.25)) {
      const field = r.pick(issueFields);
      const first = r.pick(field.values);
      const second = r.pick(field.values.filter((value) => value !== first));
      const common = { actor, fieldName: field.name, fieldKind: field.kind };
      const added: MockConversationOnlyItem = { type: 'issue-field-added', id: id('FA'), ...common, previousValue: null, value: first, createdAt: '' };
      const followUp = r.pick(['changed', 'removed', 'none'] as const);
      if (followUp === 'changed') {
        runs.push([added, { type: 'issue-field-changed', id: id('FC'), ...common, previousValue: first, value: second, createdAt: '' }]);
      } else if (followUp === 'removed') {
        runs.push([added, { type: 'issue-field-removed', id: id('FR'), ...common, previousValue: first, value: null, createdAt: '' }]);
      } else {
        runs.push([added]);
      }
    }
    // Each run gets its own spot in the timeline; the placeholder times above are replaced here.
    for (const run of runs) {
      const { timeline } = conversation;
      const index = r.int(-1, timeline.length - 1);
      const lower = index < 0 ? Date.parse(conversation.createdAt) : Date.parse(timeline[index].createdAt);
      const upper = index + 1 < timeline.length ? Date.parse(timeline[index + 1].createdAt) : lower + 60 * MINUTE_MS;
      const base = between(lower, upper, 0.5);
      const placed = run.map((item, position) => ({ ...item, createdAt: toIso(base + position * SECOND_MS) }));
      conversation.timeline = [...timeline.slice(0, index + 1), ...placed, ...timeline.slice(index + 1)];
    }
  }
}

/** Offsets the seed of the stream `addBranchAndQueueEvents` draws from, so it never repeats another stream. */
const BRANCH_AND_QUEUE_SEED_OFFSET = 275_604_541;
const baseBranches = ['main', 'develop', 'release/2.0'];

/**
 * Adds merge queue, stack, and base branch events to pull requests: queued and removed again, added to or removed from a stack, and a base branch deleted, force-pushed, or changed by GitHub.
 * It draws from its own random stream and its own ids, so every other part of the inbox stays the same for a seed.
 */
function addBranchAndQueueEvents(r: Random, threads: MockThread[]) {
  let idCounter = 0;
  const id = (prefix: string) => {
    idCounter += 1;
    return `${prefix}_kwDObq${String(idCounter).padStart(6, '0')}`;
  };
  for (const { conversation } of threads) {
    if (conversation.kind !== 'pullRequest') {
      continue;
    }
    const actor = conversation.author.login;
    const runs: MockConversationOnlyItem[][] = [];
    if (r.chance(0.2)) {
      const queued: MockConversationOnlyItem = { type: 'added-to-merge-queue', id: id('MQ'), actor, createdAt: '' };
      runs.push(r.chance(0.5) ? [queued, { type: 'removed-from-merge-queue', id: id('MR'), actor, reason: r.pick(['failed status checks', 'a merge conflict', null]), createdAt: '' }] : [queued]);
    }
    if (r.chance(0.2)) {
      const stackNumber = r.int(1, 30);
      const added: MockConversationOnlyItem = { type: 'added-to-stack', id: id('SA'), actor, stackNumber, createdAt: '' };
      runs.push(r.chance(0.4) ? [added, { type: 'removed-from-stack', id: id('SR'), actor, stackNumber, createdAt: '' }] : [added]);
    }
    if (r.chance(0.3)) {
      const [oldBase, newBase] = r.pick([
        [baseBranches[1], baseBranches[0]],
        [baseBranches[2], baseBranches[0]],
      ]);
      const kind = r.pick(['deleted', 'force-pushed', 'changed', 'failed'] as const);
      if (kind === 'deleted') {
        runs.push([
          { type: 'base-ref-deleted', id: id('BD'), actor, refName: oldBase, createdAt: '' },
          { type: 'automatic-base-change-succeeded', id: id('AS'), actor, oldBase, newBase, createdAt: '' },
        ]);
      } else if (kind === 'force-pushed') {
        runs.push([{ type: 'base-ref-force-pushed', id: id('BF'), actor, refName: oldBase, beforeOid: hex40(r).slice(0, 7), afterOid: hex40(r).slice(0, 7), createdAt: '' }]);
      } else if (kind === 'changed') {
        runs.push([{ type: 'automatic-base-change-succeeded', id: id('AS'), actor, oldBase, newBase, createdAt: '' }]);
      } else {
        runs.push([{ type: 'automatic-base-change-failed', id: id('AF'), actor, oldBase, newBase, createdAt: '' }]);
      }
    }
    // Each run gets its own spot in the timeline; the placeholder times above are replaced here.
    for (const run of runs) {
      const { timeline } = conversation;
      const index = r.int(-1, timeline.length - 1);
      const lower = index < 0 ? Date.parse(conversation.createdAt) : Date.parse(timeline[index].createdAt);
      const upper = index + 1 < timeline.length ? Date.parse(timeline[index + 1].createdAt) : lower + 60 * MINUTE_MS;
      const base = between(lower, upper, 0.5);
      const placed = run.map((item, position) => ({ ...item, createdAt: toIso(base + position * SECOND_MS) }));
      conversation.timeline = [...timeline.slice(0, index + 1), ...placed, ...timeline.slice(index + 1)];
    }
  }
}

/** Offsets the seed of the stream `addBlockingAndHousekeepingEvents` draws from, so it never repeats another stream. */
const BLOCKING_SEED_OFFSET = 413_158_511;
const visitors = ['mock-visitor', 'mock-newcomer'];
const blockDurations = ['ONE_DAY', 'THREE_DAYS', 'ONE_WEEK', 'ONE_MONTH', 'PERMANENT'] as const;

/**
 * Adds blocking and housekeeping events: blocked-by and blocking marks and a conversion to a discussion on issues, and a deleted comment and a blocked user on issues and pull requests.
 * It draws from its own random stream and its own ids, so every other part of the inbox stays the same for a seed.
 */
function addBlockingAndHousekeepingEvents(r: Random, threads: MockThread[]) {
  let idCounter = 0;
  const id = (prefix: string) => {
    idCounter += 1;
    return `${prefix}_kwDObk${String(idCounter).padStart(6, '0')}`;
  };
  for (const { notification, conversation } of threads) {
    if (conversation.kind !== 'issue' && conversation.kind !== 'pullRequest') {
      continue;
    }
    const isIssue = conversation.kind === 'issue';
    const sameRepository = notification.repository.full_name;
    const actor = conversation.author.login;
    const related = (): MockLinked => {
      const number = conversation.number + r.int(1, 40);
      const nameWithOwner = r.chance(0.2) ? OTHER_REPOSITORY : sameRepository;
      return { kind: 'issue', number, title: r.pick(duplicateTitles), nameWithOwner, htmlUrl: `https://github.com/${nameWithOwner}/issues/${number}` };
    };
    const runs: MockConversationOnlyItem[][] = [];
    if (isIssue && r.chance(0.2)) {
      const linked = related();
      const added: MockConversationOnlyItem = { type: 'blocked-by-added', id: id('BA'), actor, related: linked, createdAt: '' };
      runs.push(r.chance(0.3) ? [added, { ...added, type: 'blocked-by-removed', id: id('BR'), createdAt: '' }] : [added]);
    }
    if (isIssue && r.chance(0.2)) {
      const linked = related();
      const added: MockConversationOnlyItem = { type: 'blocking-added', id: id('GA'), actor, related: linked, createdAt: '' };
      runs.push(r.chance(0.3) ? [added, { ...added, type: 'blocking-removed', id: id('GR'), createdAt: '' }] : [added]);
    }
    if (isIssue && r.chance(0.1)) {
      const discussionNumber = r.int(1, 60);
      runs.push([{ type: 'converted-to-discussion', id: id('CD'), actor, discussionNumber, title: r.pick(duplicateTitles), url: `https://github.com/${sameRepository}/discussions/${discussionNumber}`, createdAt: '' }]);
    }
    if (r.chance(0.2)) {
      runs.push([{ type: 'comment-deleted', id: id('CX'), actor, author: r.pick(visitors), createdAt: '' }]);
    }
    if (r.chance(0.15)) {
      runs.push([{ type: 'user-blocked', id: id('UB'), actor, user: r.pick(visitors), duration: r.pick(blockDurations), createdAt: '' }]);
    }
    // Each run gets its own spot in the timeline; the placeholder times above are replaced here.
    for (const run of runs) {
      const { timeline } = conversation;
      const index = r.int(-1, timeline.length - 1);
      const lower = index < 0 ? Date.parse(conversation.createdAt) : Date.parse(timeline[index].createdAt);
      const upper = index + 1 < timeline.length ? Date.parse(timeline[index + 1].createdAt) : lower + 60 * MINUTE_MS;
      const base = between(lower, upper, 0.5);
      const placed = run.map((item, position) => ({ ...item, createdAt: toIso(base + position * SECOND_MS) }));
      conversation.timeline = [...timeline.slice(0, index + 1), ...placed, ...timeline.slice(index + 1)];
    }
  }
}

/** Offsets the seed of the stream `addDeploymentAndPinEvents` draws from, so it never repeats another stream. */
const DEPLOYMENT_SEED_OFFSET = 573_259_391;
const deploymentEnvironments = ['Preview', 'Production', 'github-pages'];

/**
 * Adds deployment events to pull requests (deployed, and moved to another environment) and pinned and unpinned comments to issues and pull requests.
 * It draws from its own random stream and its own ids, so every other part of the inbox stays the same for a seed.
 */
function addDeploymentAndPinEvents(r: Random, threads: MockThread[]) {
  let idCounter = 0;
  const id = (prefix: string) => {
    idCounter += 1;
    return `${prefix}_kwDObd${String(idCounter).padStart(6, '0')}`;
  };
  for (const { notification, conversation } of threads) {
    if (conversation.kind !== 'issue' && conversation.kind !== 'pullRequest') {
      continue;
    }
    const isPullRequest = conversation.kind === 'pullRequest';
    const actor = conversation.author.login;
    const runs: MockConversationOnlyItem[][] = [];
    if (isPullRequest && r.chance(0.3)) {
      const environment = r.pick(deploymentEnvironments);
      const deployed: MockConversationOnlyItem = { type: 'deployed', id: id('DP'), actor, environment, createdAt: '' };
      runs.push(r.chance(0.3) ? [deployed, { type: 'deployment-environment-changed', id: id('DC'), actor, environment: r.pick(deploymentEnvironments), createdAt: '' }] : [deployed]);
    }
    if (r.chance(0.2)) {
      const path = isPullRequest ? 'pull' : 'issues';
      const url = `https://github.com/${notification.repository.full_name}/${path}/${conversation.number}#issuecomment-${r.int(1_000_000, 9_999_999)}`;
      const pinned: MockConversationOnlyItem = { type: 'comment-pinned', id: id('CP'), actor, url, createdAt: '' };
      runs.push(r.chance(0.4) ? [pinned, { type: 'comment-unpinned', id: id('CU'), actor, url, createdAt: '' }] : [pinned]);
    }
    // Each run gets its own spot in the timeline; the placeholder times above are replaced here.
    for (const run of runs) {
      const { timeline } = conversation;
      const index = r.int(-1, timeline.length - 1);
      const lower = index < 0 ? Date.parse(conversation.createdAt) : Date.parse(timeline[index].createdAt);
      const upper = index + 1 < timeline.length ? Date.parse(timeline[index + 1].createdAt) : lower + 60 * MINUTE_MS;
      const base = between(lower, upper, 0.5);
      const placed = run.map((item, position) => ({ ...item, createdAt: toIso(base + position * SECOND_MS) }));
      conversation.timeline = [...timeline.slice(0, index + 1), ...placed, ...timeline.slice(index + 1)];
    }
  }
}

/** Offsets the seed of the stream `addArchiveEvents` draws from, so it never repeats another stream. */
const ARCHIVE_SEED_OFFSET = 633_910_099;

/**
 * Adds an archive, sometimes undone, to some closed pull requests.
 * It draws from its own random stream and its own ids, so every other part of the inbox stays the same for a seed.
 */
function addArchiveEvents(r: Random, threads: MockThread[]) {
  let idCounter = 0;
  const id = (prefix: string) => {
    idCounter += 1;
    return `${prefix}_kwDOar${String(idCounter).padStart(6, '0')}`;
  };
  for (const { conversation } of threads) {
    if (conversation.kind !== 'pullRequest' || conversation.state === 'OPEN' || !r.chance(0.15)) {
      continue;
    }
    const { timeline } = conversation;
    const last = timeline.length > 0 ? timeline[timeline.length - 1].createdAt : conversation.createdAt;
    const at = (step: number) => toIso(Date.parse(last) + step * SECOND_MS);
    const actor = conversation.author.login;
    const unarchived: MockConversationOnlyItem[] = r.chance(0.4) ? [{ type: 'unarchived', id: id('UA'), actor, createdAt: at(2) }] : [];
    conversation.timeline = [...timeline, { type: 'archived', id: id('AR'), actor, createdAt: at(1) }, ...unarchived];
  }
}

/** Offsets the seed of the stream `addLabelBursts` draws from, so it never repeats another stream. */
const LABEL_BURST_SEED_OFFSET = 715_225_739;

/**
 * Adds a burst of two to four label changes by one actor, a second apart, at one spot in some issues and pull requests, as when a maintainer triages several labels at once.
 * It draws from its own random stream and its own ids, so every other part of the inbox stays the same for a seed.
 */
function addLabelBursts(r: Random, threads: MockThread[]) {
  let idCounter = 0;
  const id = (prefix: string) => {
    idCounter += 1;
    return `${prefix}_kwDOlb${String(idCounter).padStart(6, '0')}`;
  };
  for (const { conversation } of threads) {
    if ((conversation.kind !== 'issue' && conversation.kind !== 'pullRequest') || !r.chance(0.25)) {
      continue;
    }
    const actor = conversation.author.login;
    const start = r.int(0, mockLabels.length - 1);
    const labels = Array.from({ length: r.int(2, 4) }, (_, offset) => mockLabels[(start + offset) % mockLabels.length]);
    const removesLast = r.chance(0.4);
    const burst: MockConversationOnlyItem[] = labels.map((label, position) => ({ type: removesLast && position === labels.length - 1 ? 'unlabeled' : 'labeled', id: id('LB'), actor, label, createdAt: '' }));
    const { timeline } = conversation;
    const index = r.int(-1, timeline.length - 1);
    const lower = index < 0 ? Date.parse(conversation.createdAt) : Date.parse(timeline[index].createdAt);
    const upper = index + 1 < timeline.length ? Date.parse(timeline[index + 1].createdAt) : lower + 60 * MINUTE_MS;
    const base = between(lower, upper, 0.5);
    const placed = burst.map((item, position) => ({ ...item, createdAt: toIso(base + position * SECOND_MS) }));
    conversation.timeline = [...timeline.slice(0, index + 1), ...placed, ...timeline.slice(index + 1)];
  }
}

/** Offsets the seed of the stream `addRepositoryLabels` draws from, so it never repeats another stream. */
const REPOSITORY_LABELS_SEED_OFFSET = 879_190_747;

/** Labels a repository defines for itself. None is in `mockLabels`, so a later `unlabeled` event never removes one. */
const repositoryLabels = [
  'regression',
  'priority: high',
  'needs design',
  'customer report',
  ...['billing', 'search', 'sign-in', 'dashboard', 'exports', 'onboarding', 'team settings', 'notification preferences', 'mobile layout', 'calendar', 'reports', 'file uploads', 'keyboard shortcuts', 'webhooks', 'audit log', 'localization'].map(
    (area) => `area: ${area}`
  ),
];

/** The labels a new item is opened with: often none, usually a few, and sometimes more than the conversation header fits. */
function drawRepositoryLabels(r: Random): string[] {
  const [min, max] = r.weighted([
    [[0, 0], 45],
    [[1, 3], 35],
    [[6, 12], 20],
  ] as const);
  return distinct(r, repositoryLabels, r.int(min, max));
}

/** `labeled` events for the labels an issue or pull request is opened with, dated when it was opened. */
export function openingLabels(r: Random, idPrefix: string, actor: string, createdAt: string): MockTimelineItem[] {
  return drawRepositoryLabels(r).map((label, index) => ({ type: 'labeled', id: `${idPrefix}_${index}`, actor, label, createdAt }));
}

/**
 * Opens some issues, pull requests, and discussions with labels of their repository.
 * It draws from its own random stream and its own ids, so every other part of the inbox stays the same for a seed.
 */
function addRepositoryLabels(r: Random, threads: MockThread[]) {
  for (const { conversation, notification } of threads) {
    if (conversation.kind === 'issue' || conversation.kind === 'pullRequest') {
      conversation.timeline.unshift(...openingLabels(r, `RL_${notification.id}`, conversation.author.login, conversation.createdAt));
    } else if (conversation.kind === 'discussion') {
      conversation.labels = drawRepositoryLabels(r);
    }
  }
}

/** What a pull request's row says about its checks. */
export type MockCheckStatus = 'passing' | 'failing' | 'running' | 'none';

/** Replaces the head commit's checks with one CI run in that status, or removes them. */
export function setCheckStatus(pullRequest: MockPullRequestConversation, status: MockCheckStatus): void {
  if (status === 'none') {
    pullRequest.checks = null;
    return;
  }
  const running = status === 'running';
  const conclusion = status === 'failing' ? 'FAILURE' : 'SUCCESS';
  const state = running ? 'PENDING' : conclusion;
  pullRequest.checks = {
    state,
    contexts: [
      {
        __typename: 'CheckRun',
        name: 'test',
        status: running ? 'IN_PROGRESS' : 'COMPLETED',
        conclusion: running ? null : conclusion,
        startedAt: pullRequest.createdAt,
        completedAt: running ? null : pullRequest.createdAt,
        detailsUrl: null,
        isRequired: false,
        workflow: { name: 'CI', event: 'pull_request' },
        appName: 'GitHub Actions',
      },
    ],
  };
}

/** Whether a pull request's row shows a check status: an open one the signed-in user opened or can push to the base of. */
export function showsCheckStatus(pullRequest: MockPullRequestConversation, repo: string, login: string): boolean {
  return pullRequest.state === 'OPEN' && (pullRequest.author.login === login || viewerPermissionOf(repo, login) !== 'READ');
}

/** Offsets the seed of the stream `addPullRequestChecks` draws from. */
const PULL_REQUEST_CHECKS_SEED_OFFSET = 190_457_311;

const WORKFLOW_RUN_ID_BASE = 32_000_000_000;

/**
 * Gives the pull requests their head commit's checks, as GitHub's checks list shows them. One open pull request, the one
 * the seeded CI notification belongs to when there is one, fails with a mix of every state: a failing and a cancelled
 * required check, successful and skipped ones, a running one, a third-party app, and a commit status. One pull request has no
 * checks at all. One unread open pull request is read after its last timeline item, so its checks are the only thing new. Of the
 * open pull requests whose row shows a status, one is still running and one has no checks. The rest pass. It draws from its own random stream, so every other part of the inbox stays the same for a seed.
 * Returns the thread of the one with the mixed failure.
 */
function addPullRequestChecks(r: Random, ctx: Context, threads: MockThread[]): MockThread | undefined {
  const pullRequests = threads.flatMap((thread) => (thread.conversation.kind === 'pullRequest' ? [{ thread, conversation: thread.conversation }] : []));
  const open = pullRequests.filter(({ conversation }) => conversation.state === 'OPEN');
  const ciRepo = ctx.ciThreads.find((ci) => ci.seeded && !ci.form && ci.outcome === 'one')?.repo.full_name;
  const inCiRepo = open.filter(({ thread }) => thread.notification.repository.full_name === ciRepo);
  const failing = inCiRepo.find(({ conversation }) => conversation.author.login === ctx.login) ?? inCiRepo[0] ?? open[0];
  const unchecked = pullRequests.find((pullRequest) => pullRequest !== failing && pullRequest.conversation.state === 'CLOSED') ?? pullRequests.find((pullRequest) => pullRequest !== failing);
  if (failing) {
    failing.conversation.mergeConflicts = true;
  }
  let jobId = 0;
  for (const pullRequest of pullRequests) {
    if (pullRequest === unchecked) {
      pullRequest.conversation.checks = null;
      continue;
    }
    const { conversation, thread } = pullRequest;
    const repoUrl = thread.notification.repository.html_url;
    const last = conversation.timeline.at(-1);
    const startMs = Date.parse(last?.createdAt ?? conversation.createdAt) + MINUTE_MS;
    const runId = WORKFLOW_RUN_ID_BASE + conversation.number;
    const run = (name: string, conclusion: MockCheckRun['conclusion'], offsetMinutes: number, overrides: Partial<MockCheckRun> = {}): MockCheckRun => {
      jobId += 1;
      const started = toIso(startMs + offsetMinutes * MINUTE_MS);
      const running = conclusion === null;
      return {
        __typename: 'CheckRun',
        name,
        status: running ? 'IN_PROGRESS' : 'COMPLETED',
        conclusion,
        startedAt: started,
        completedAt: running ? null : toIso(Date.parse(started) + (conclusion === 'SKIPPED' ? 0 : r.int(1, 6) * MINUTE_MS)),
        detailsUrl: `${repoUrl}/actions/runs/${runId}/job/${33_000_000_000 + jobId}`,
        isRequired: false,
        workflow: { name: 'CI', event: 'pull_request' },
        appName: 'GitHub Actions',
        ...overrides,
      };
    };
    if (pullRequest === failing) {
      conversation.checks = {
        state: 'FAILURE',
        contexts: [
          run('test-rust (macos-latest)', 'FAILURE', 0, { isRequired: true }),
          run('test-rust (windows-latest)', 'CANCELLED', 0, { isRequired: true }),
          run('test-rust (ubuntu-22.04)', 'SUCCESS', 0, { isRequired: true }),
          run('test-webview', 'SUCCESS', 0, { isRequired: true }),
          run('lint', 'SUCCESS', 0),
          run('typecheck', 'SUCCESS', 0),
          run('build-docs', 'SKIPPED', 1),
          run('e2e', null, 2),
          run('Vercel: preview', 'SUCCESS', 0, { workflow: null, appName: 'Vercel', detailsUrl: 'https://vercel.com/mock/preview' }),
          { __typename: 'StatusContext', context: 'ci/external-lint', state: 'SUCCESS', description: 'Lint passed', targetUrl: 'https://ci.example.com/builds/42', createdAt: toIso(startMs), isRequired: false },
        ],
      };
      continue;
    }
    const names = ['lint', 'test-webview', 'test-rust (ubuntu-22.04)'];
    conversation.checks = { state: 'SUCCESS', contexts: names.slice(0, r.int(1, names.length)).map((name) => run(name, 'SUCCESS', 0)) };
  }
  const checkedOnly = pullRequests.find((pullRequest) => pullRequest !== failing && pullRequest !== unchecked && pullRequest.thread.notification.unread && pullRequest.conversation.state === 'OPEN');
  if (checkedOnly) {
    // Read after the last timeline item and before its checks start, so the checks are the only thing new.
    const { notification } = checkedOnly.thread;
    const lastMs = Date.parse(checkedOnly.conversation.timeline.at(-1)?.createdAt ?? checkedOnly.conversation.createdAt);
    notification.last_read_at = toIso(lastMs + MINUTE_MS / 2);
    notification.updated_at = toIso(Math.max(Date.parse(notification.updated_at), lastMs + 2 * MINUTE_MS));
  }
  // Set after the loop, so no pull request's draws move.
  const [running, noChecks] = open.filter((pullRequest) => pullRequest !== failing && pullRequest !== checkedOnly && showsCheckStatus(pullRequest.conversation, pullRequest.thread.notification.repository.full_name, ctx.login));
  if (running) {
    setCheckStatus(running.conversation, 'running');
  }
  if (noChecks) {
    setCheckStatus(noChecks.conversation, 'none');
  }
  return failing?.thread;
}

/** Offsets the seed of the stream `buildWorkflowRuns` draws from, so it never repeats another stream. */
const WORKFLOW_RUN_SEED_OFFSET = 463_812_907;

interface RunSpec {
  repo: Repository;
  workflow: string;
  branch: string;
  conclusion: RunConclusion;
  attempt: number;
  actor: string;
  event: 'push' | 'pull_request' | 'workflow_dispatch';
  /** When the run finished, as a time before its notification. */
  finishedMs: number;
}

function loginId(login: string): number {
  return Array.from(login).reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) % 9_000_000, 7) + 1_000_000;
}

const RUN_ID_BASE = 30_000_000_000;
const JOB_ID_BASE = 31_000_000_000;

interface RunFields extends Omit<RunSpec, 'repo' | 'finishedMs'> {
  id: number;
  runNumber: number;
  headSha: string;
  message: string;
  createdMs: number;
  finishedMs: number;
}

function buildRun(repo: Repository, { id, workflow, branch, headSha, message, runNumber, event, conclusion, attempt, actor, createdMs, finishedMs }: RunFields): MockWorkflowRun {
  const user = buildSimpleUser(actor, loginId(actor), 'User');
  return {
    id,
    name: workflow,
    head_branch: branch,
    head_sha: headSha,
    head_commit: { id: headSha, message },
    run_number: runNumber,
    event,
    status: 'completed',
    conclusion,
    run_attempt: attempt,
    workflow_id: workflowIds[workflow],
    html_url: `${repo.html_url}/actions/runs/${id}`,
    created_at: toIso(createdMs),
    run_started_at: toIso(createdMs),
    updated_at: toIso(finishedMs),
    actor: user,
    triggering_actor: user,
    repository: { id: repo.id, name: repo.name, full_name: repo.full_name, html_url: repo.html_url },
  };
}

interface AddedRunSpec {
  repository: Repository;
  workflow: string;
  branch: string;
  event: RunSpec['event'];
  headSha: string;
  conclusion: 'success' | 'failure';
  actor: string;
  finishedMs: number;
}

/** Adds a run with its jobs, numbered after the ones the inbox has. */
export function addWorkflowRun(inbox: Pick<MockInbox, 'workflowRuns' | 'workflowJobs'>, r: Random, { repository, headSha, finishedMs, ...spec }: AddedRunSpec): void {
  const id = inbox.workflowRuns.reduce((highest, run) => Math.max(highest, run.id), RUN_ID_BASE) + 1;
  const runNumber = inbox.workflowRuns.reduce((highest, run) => (run.repository.full_name === repository.full_name && run.name === spec.workflow ? Math.max(highest, run.run_number) : highest), 0) + 1;
  let jobId = inbox.workflowJobs.reduce((highest, job) => Math.max(highest, job.id), JOB_ID_BASE);
  const run = buildRun(repository, { ...spec, id, runNumber, headSha, message: r.pick(commitMessages), attempt: 1, createdMs: finishedMs - 2 * MINUTE_MS, finishedMs });
  inbox.workflowRuns.push(run);
  inbox.workflowJobs.push(
    ...buildJobs(r, run, () => {
      jobId += 1;
      return jobId;
    })
  );
}

function buildJobs(r: Random, run: MockWorkflowRun, nextJobId: () => number): MockWorkflowJob[] {
  const startMs = Date.parse(run.run_started_at ?? run.created_at);
  const endMs = Date.parse(run.updated_at);
  type JobConclusion = 'success' | 'failure' | 'cancelled' | 'skipped';
  /** The last step takes the job's conclusion: it is the step that failed or was running when the job was cancelled. */
  const job = (name: string, conclusion: JobConclusion, stepNames: string[]): MockWorkflowJob => {
    const id = nextJobId();
    const skipped = conclusion === 'skipped';
    const jobStart = skipped ? endMs : startMs + r.int(2, 8) * SECOND_MS;
    return {
      id,
      run_id: run.id,
      name,
      status: 'completed',
      conclusion,
      started_at: toIso(jobStart),
      completed_at: toIso(skipped ? jobStart : endMs),
      html_url: `${run.repository.html_url}/actions/runs/${run.id}/job/${id}`,
      steps: skipped
        ? []
        : stepNames.map((stepName, index) => ({
            name: stepName,
            number: index + 1,
            status: 'completed',
            conclusion: index === stepNames.length - 1 && conclusion !== 'success' ? conclusion : 'success',
            started_at: toIso(jobStart + index * SECOND_MS),
            completed_at: toIso(jobStart + (index + 1) * SECOND_MS),
          })),
    };
  };
  const setup = ['Set up job', 'Run actions/checkout@v4', 'Install dependencies'];
  const lint = (conclusion: JobConclusion) => job('lint', conclusion, [...setup, 'Run lint']);
  switch (run.conclusion) {
    case 'startup_failure':
      // GitHub never starts a job for a run that fails at startup.
      return [];
    case 'success':
      return [lint('success'), job('test', 'success', [...setup, 'Run tests'])];
    case 'cancelled':
      return [lint('success'), job('test', 'cancelled', [...setup, 'Run tests']), job('deploy', 'skipped', [])];
    case 'skipped':
      return [lint('skipped'), job('test', 'skipped', []), job('deploy', 'skipped', [])];
    default:
      return [lint('success'), job('test', 'failure', [...setup, 'Run tests']), job('deploy', 'skipped', [])];
  }
}

/**
 * Builds the workflow runs and jobs that the CI threads' notifications refer to. A run's `updated_at` falls before its thread's
 * notification, the way GitHub notifies a little after a run finishes. It draws from its own random stream and its own ids, so
 * every other part of the inbox stays the same for a seed.
 */
function buildWorkflowRuns(r: Random, ctx: Context, threads: MockThread[]): { workflowRuns: MockWorkflowRun[]; workflowJobs: MockWorkflowJob[] } {
  const workflowRuns: MockWorkflowRun[] = [];
  const workflowJobs: MockWorkflowJob[] = [];
  const updatedAtByThread = new Map(threads.map(({ notification }) => [notification.id, Date.parse(notification.updated_at)]));
  const runNumbers = new Map<string, number>();
  let runCounter = 0;
  let jobCounter = 0;
  const nextJobId = () => {
    jobCounter += 1;
    return JOB_ID_BASE + jobCounter;
  };
  const otherActor = otherUserLogins.find((name) => name !== ctx.login) ?? otherUserLogins[0];

  const addRun = ({ repo, finishedMs, ...spec }: RunSpec) => {
    runCounter += 1;
    const id = RUN_ID_BASE + runCounter;
    const numberKey = `${repo.full_name}/${spec.workflow}`;
    const runNumber = (runNumbers.get(numberKey) ?? r.int(40, 400)) + 1;
    runNumbers.set(numberKey, runNumber);
    const headSha = hex40(r);
    const createdMs = finishedMs - r.int(60, 300) * SECOND_MS;
    const run = buildRun(repo, { ...spec, id, runNumber, headSha, message: r.pick(commitMessages), createdMs, finishedMs });
    workflowRuns.push(run);
    workflowJobs.push(...buildJobs(r, run, nextJobId));
  };

  for (const { threadId, repo, workflow, branch, outcome, seeded, form, conclusion, attempt } of ctx.ciThreads) {
    const notifiedMs = updatedAtByThread.get(threadId);
    if (notifiedMs === undefined) {
      throw new Error(`No thread ${threadId} for its CI runs`);
    }
    const event = PULL_REQUEST_CI_BRANCHES.has(branch) ? 'pull_request' : 'push';
    const failed = (offsetSeconds: number, actor = ctx.login): RunSpec => ({ repo, workflow, branch, conclusion, attempt, actor, event, finishedMs: notifiedMs - offsetSeconds * SECOND_MS });
    if (outcome === 'none') {
      addRun(failed(10 * 60));
      continue;
    }
    addRun(failed(r.int(15, 25)));
    if (outcome === 'many') {
      addRun(failed(r.int(45, 55)));
    }
    if (seeded && !form && outcome === 'one') {
      addRun({ ...failed(r.int(26, 35)), branch: 'main' });
      addRun({ ...failed(r.int(36, 45)), conclusion: 'success' });
      addRun({ ...failed(r.int(46, 55)), actor: otherActor });
      addRun({ ...failed(r.int(56, 65)), workflow: 'Lint' });
    }
  }
  return { workflowRuns, workflowJobs };
}

export const MOCK_CASES_REPO = 'mock-org/mock-cases';

type MockCaseType = 'Issue' | 'PullRequest' | 'Discussion' | 'Commit' | 'Release' | 'CheckSuite';

interface MockCase {
  /** A discussion comment with a minimized reply between two plain ones. */
  minimizedReply?: true;
  /** The issue or pull request number, and the source of the thread id. Fixed per case, so a case keeps its thread id when cases are added. */
  number: number;
  title: string;
  type: MockCaseType;
  failure?: MockFailure;
  branchChange?: MockBranchChange;
  /** A merged pull request whose branch a rule forbids deleting, so the app never offers to delete it. */
  protection?: MockBranchProtection;
  unreadableReference?: true;
  /** A merged pull request by the user whose branch deletes without trouble, so a bulk run has pull requests to work through. */
  deletable?: true;
  /** A pull request by the user that was closed without merging and whose branch deletes without trouble. */
  closedUnmerged?: true;
  /** The labels on an issue or a discussion that loads without trouble. */
  labels?: readonly string[];
  /** An issue that loads without trouble and whose post holds code blocks. */
  codeBlocks?: true;
  /** An issue that loads without trouble and whose post and comment hold each kind of link. */
  links?: true;
  /** Checks that the base branch requires on a pull request where nothing has reported. */
  unreportedChecks?: readonly string[];
  /** A pull request in a stack that loads without trouble. */
  stack?: MockStackCase;
  /** An issue or pull request whose details load without trouble. */
  details?: MockDetailsCase;
  /** An issue whose description and comments were edited, by their author and by someone else. */
  editedComments?: true;
}

type MockDetailsCase = 'reviewers' | 'linked' | 'empty';

type MockStackCase = 'open' | 'autoMerge' | 'merged' | 'mergedByUser';

const mergedEntry = (number: number, title: string, headRefName: string): MockStackEntry => ({ number, title, state: 'MERGED', isDraft: false, headRefName, checkState: 'SUCCESS' });

const stackCases: Record<MockStackCase, { description: string; stack: MockStack }> = {
  open: {
    description: 'An open pull request in the middle of a stack, whose base branch requires a check that has not started.',
    stack: {
      number: 1,
      baseRefName: 'main',
      // Only the bottom pull request targets `main`, so only its base branch carries the requirement.
      below: [{ ...mergedEntry(101, 'Add the settings storage layer', 'feat/settings-storage'), requiredChecks: ['integration-tests'] }],
      above: [
        { number: 102, title: 'Add the settings screen with search, keyboard navigation, and a reset button for each section', state: 'OPEN', isDraft: true, headRefName: 'feat/settings-screen', checkState: 'PENDING' },
        { number: 103, title: 'Sync settings between devices', state: 'OPEN', isDraft: false, headRefName: 'feat/settings-sync', checkState: 'FAILURE' },
      ],
    },
  },
  autoMerge: {
    description: 'An open pull request at the top of a stack that merges automatically once a required check passes.',
    stack: {
      number: 4,
      baseRefName: 'main',
      below: [{ number: 131, title: 'Add the digest table', state: 'OPEN', isDraft: false, headRefName: 'feat/digest-table', checkState: 'SUCCESS', autoMerge: true, requiredChecks: ['integration-tests'] }],
      above: [],
    },
  },
  merged: {
    description: 'A merged pull request in a fully merged stack, whose head branch is already deleted.',
    stack: {
      number: 2,
      baseRefName: 'main',
      below: [mergedEntry(111, 'Add the export file format', 'feat/export-format')],
      above: [mergedEntry(112, 'Add the Export button', 'feat/export-button')],
    },
  },
  mergedByUser: {
    description: 'A merged pull request by you in a stack, whose head branch can be deleted.',
    stack: {
      number: 3,
      baseRefName: 'main',
      below: [mergedEntry(121, 'Move the date helpers into one module', 'refactor/date-helpers')],
      above: [{ number: 122, title: 'Show relative dates in the list', state: 'OPEN', isDraft: false, headRefName: 'feat/relative-dates', checkState: 'SUCCESS' }],
    },
  },
};

const REVIEWERS_CASE = { number: 55, title: 'Details: every reviewer status' };
const LINKED_CASE = { number: 56, title: 'Details: assignee, milestone, project, and linked pull request' };

const detailsCaseDescriptions: Record<MockDetailsCase, string> = {
  reviewers: 'An open pull request with a reviewer in each status, a code owner request, a team request, and an issue it closes.',
  linked: 'An issue with an assignee, a milestone, a project, and a pull request that closes it.',
  empty: 'An issue whose details hold nothing.',
};

/** The details of a case, whose linked items are each other's cases. */
function mockCaseDetails(kind: MockDetailsCase, repo: Repository): MockDetails {
  const person = (login: string): MockAuthor => ({ login, avatarUrl: mockAvatarUrl(login) });
  const linkedTo = ({ number, title }: typeof LINKED_CASE, path: 'issues' | 'pull'): MockDetailsLinkedItem => ({ state: 'OPEN', isDraft: false, title, number, url: `${repo.html_url}/${path}/${number}` });
  switch (kind) {
    case 'reviewers': {
      const approver = person('carol-eng');
      const changesRequester = person('dave-ops');
      return {
        reviewRequests: [
          { asCodeOwner: false, reviewer: { kind: 'user', user: person('bob-codes') } },
          { asCodeOwner: true, reviewer: { kind: 'user', user: person('frank-qa') } },
          { asCodeOwner: false, reviewer: { kind: 'team', name: 'platform', avatarUrl: mockAvatarUrl('mock-org/platform') } },
        ],
        latestReviews: [
          { state: 'COMMENTED', author: approver },
          { state: 'CHANGES_REQUESTED', author: changesRequester },
          { state: 'COMMENTED', author: person('erin-ui') },
        ],
        latestOpinionatedReviews: [
          { state: 'APPROVED', author: approver },
          { state: 'CHANGES_REQUESTED', author: changesRequester },
        ],
        linkedItems: [linkedTo(LINKED_CASE, 'issues')],
      };
    }
    case 'linked':
      return {
        assignees: [person('grace-docs')],
        projects: [
          { ...projects[0], status: projectStatuses[1], isArchived: false },
          { ...projects[1], status: projectStatuses[3], isArchived: true },
        ],
        milestone: { title: mockMilestones[1], url: `${repo.html_url}/milestone/2` },
        linkedItems: [linkedTo(REVIEWERS_CASE, 'pull')],
      };
    case 'empty':
      return {};
  }
}

/** The workflow run branch of the CI run case. The workflow runs request names it, which is how the mock finds the case. */
export const MOCK_CASE_CI_BRANCH = 'mock-case-ci';

const notFound = (operation: MockFailureOperation): MockFailure => ({ operation, kind: 'notFound' });
const refresh = (kind: MockFailureKind): MockFailure => ({ operation: 'conversation', kind, timing: 'afterRefresh' });

/** How many merged pull requests with a deletable branch the mock cases hold, enough to watch a bulk run's progress. */
const DELETABLE_CASE_COUNT = 8;

/** How many extra merged pull requests whose `deleteRef` is refused by branch protection, so a run's Not deleted list has several rows. */
const PROTECTED_AT_DELETE_CASE_COUNT = 5;

/** More labels than the conversation header fits, some with long names. */
const manyLabels = ['bug', ...repositoryLabels];

/**
 * In the order of their place in the inbox, from the top. Add a new group at the start, and a new case beside its group, so the
 * latest work is the first of the cases. Each title names the request it is about and the case.
 */
const mockCases: readonly MockCase[] = [
  { number: 61, title: 'Conversation: hidden reply between two replies', type: 'Discussion', minimizedReply: true },
  { number: 60, title: 'Conversation: links', type: 'Issue', links: true },
  { number: 59, title: 'Conversation: edited comments', type: 'Issue', editedComments: true },
  { ...REVIEWERS_CASE, type: 'PullRequest', details: 'reviewers' },
  { ...LINKED_CASE, type: 'Issue', details: 'linked' },
  { number: 57, title: 'Details: nothing to show', type: 'Issue', details: 'empty' },
  { number: 58, title: 'Details: server error', type: 'Issue', failure: { operation: 'details', kind: 'serverError' } },
  { number: 51, title: 'Stack: middle of an open stack', type: 'PullRequest', stack: 'open' },
  { number: 52, title: 'Stack: fully merged, branch already deleted', type: 'PullRequest', stack: 'merged' },
  { number: 53, title: 'Stack: your merged pull request with a branch to delete', type: 'PullRequest', stack: 'mergedByUser' },
  { number: 54, title: 'Stack: auto-merge on', type: 'PullRequest', stack: 'autoMerge' },
  { number: 50, title: 'Delete branch: closed without merging', type: 'PullRequest', closedUnmerged: true },
  { number: 49, title: 'PR checks: required checks not started', type: 'PullRequest', unreportedChecks: ['build', 'lint', 'type-check', 'unit-tests'] },
  { number: 46, title: 'Conversation: more labels than the header fits', type: 'Issue', labels: manyLabels },
  { number: 47, title: 'Conversation: discussion with labels', type: 'Discussion', labels: ['documentation', 'needs triage'] },
  { number: 48, title: 'Conversation: code blocks in several languages', type: 'Issue', codeBlocks: true },
  { number: 1, title: 'Conversation: server error', type: 'Issue', failure: { operation: 'conversation', kind: 'serverError' } },
  { number: 2, title: 'Conversation: rate limit', type: 'Issue', failure: { operation: 'conversation', kind: 'rateLimited' } },
  { number: 3, title: 'Conversation: access denied', type: 'Issue', failure: { operation: 'conversation', kind: 'forbidden' } },
  { number: 4, title: 'Conversation: not found', type: 'Issue', failure: notFound('conversation') },
  { number: 5, title: "Conversation: org hasn't approved", type: 'Issue', failure: { operation: 'conversation', kind: 'restricted' } },
  { number: 14, title: 'Conversation: pull request not found', type: 'PullRequest', failure: notFound('conversation') },
  { number: 15, title: 'Conversation: discussion not found', type: 'Discussion', failure: notFound('conversation') },
  { number: 16, title: 'Conversation: commit not found', type: 'Commit', failure: notFound('conversation') },
  { number: 17, title: 'Conversation: release not found', type: 'Release', failure: notFound('conversation') },
  // GitHub's CI title format, which the app must parse to request the runs. The workflow name carries the case.
  { number: 18, title: `Conversation: CI run not found workflow run failed for ${MOCK_CASE_CI_BRANCH} branch`, type: 'CheckSuite', failure: notFound('conversation') },
  { number: 19, title: 'Refresh: server error', type: 'Issue', failure: refresh('serverError') },
  { number: 20, title: 'Refresh: rate limit', type: 'Issue', failure: refresh('rateLimited') },
  { number: 21, title: 'Refresh: access denied', type: 'Issue', failure: refresh('forbidden') },
  { number: 22, title: 'Refresh: not found', type: 'Issue', failure: refresh('notFound') },
  { number: 23, title: "Refresh: org hasn't approved", type: 'Issue', failure: refresh('restricted') },
  { number: 6, title: 'PR checks: server error', type: 'PullRequest', failure: { operation: 'checks', kind: 'serverError' } },
  { number: 7, title: 'PR checks: rate limit', type: 'PullRequest', failure: { operation: 'checks', kind: 'rateLimited' } },
  { number: 8, title: 'PR checks: access denied', type: 'PullRequest', failure: { operation: 'checks', kind: 'forbidden' } },
  { number: 9, title: 'PR checks: not found', type: 'PullRequest', failure: notFound('checks') },
  { number: 10, title: "PR checks: org hasn't approved", type: 'PullRequest', failure: { operation: 'checks', kind: 'restricted' } },
  { number: 11, title: 'Delete branch: server error', type: 'PullRequest', failure: { operation: 'deleteRef', kind: 'serverError' } },
  { number: 12, title: 'Delete branch: rate limit', type: 'PullRequest', failure: { operation: 'deleteRef', kind: 'rateLimited' } },
  { number: 13, title: 'Delete branch: branch protection', type: 'PullRequest', failure: { operation: 'deleteRef', kind: 'branchProtected' } },
  { number: 24, title: 'Delete branch: access denied', type: 'PullRequest', failure: { operation: 'deleteRef', kind: 'forbidden' } },
  { number: 25, title: 'Delete branch: branch already deleted', type: 'PullRequest', failure: notFound('deleteRef') },
  { number: 26, title: 'Delete branch: new commits after merge', type: 'PullRequest', branchChange: 'newCommits' },
  { number: 27, title: 'Delete branch: became the default branch', type: 'PullRequest', branchChange: 'defaultBranch' },
  { number: 28, title: 'Conversation: cross-reference from a private repository', type: 'PullRequest', unreadableReference: true },
  { number: 29, title: 'Delete branch: protected by a branch protection rule', type: 'PullRequest', protection: 'branchProtection' },
  { number: 30, title: 'Delete branch: protected by a ruleset', type: 'PullRequest', protection: 'ruleset' },
  { number: 31, title: "Delete branch: org hasn't approved", type: 'PullRequest', failure: { operation: 'deleteRef', kind: 'restricted' } },
  { number: 32, title: 'Delete branch: other HTTP error', type: 'PullRequest', failure: { operation: 'deleteRef', kind: 'httpError' } },
  ...Array.from({ length: DELETABLE_CASE_COUNT }, (_, index): MockCase => ({ number: 33 + index, title: `Delete branch: merged pull request ${index + 1}`, type: 'PullRequest', deletable: true })),
  ...Array.from({ length: PROTECTED_AT_DELETE_CASE_COUNT }, (_, index): MockCase => ({
    number: 33 + DELETABLE_CASE_COUNT + index,
    title: `Delete branch: branch protection ${index + 2}`,
    type: 'PullRequest',
    failure: { operation: 'deleteRef', kind: 'branchProtected' },
  })),
];

/** Outside the range of drawn repository ids, so it never matches a generated one. */
const MOCK_CASES_REPO_ID = 1_000_000_001;
/** Below the generated thread ids (from 2,000,000,000) and the mock tick ids (from 3,000,000,000). */
const MOCK_CASE_THREAD_ID_BASE = 1_900_000_000;
/** Older than the latest generated threads, so the top of the inbox looks like a real one. */
const MOCK_CASES_NEWEST_MS = BASE_TIME_MS - 48 * HOUR_MS;

const branchChangeDescriptions: Record<MockBranchChange, string> = {
  newCommits: 'After this pull request first loads, its branch gets a new commit, so Delete branch refuses.',
  defaultBranch: "After this pull request first loads, its branch becomes the repository's default branch, so Delete branch refuses.",
};

const protectionDescriptions: Record<MockBranchProtection, string> = {
  branchProtection: "A branch protection rule forbids deleting this merged pull request's branch, so the app offers no Delete branch.",
  ruleset: "A ruleset forbids deleting this merged pull request's branch, so the app offers no Delete branch.",
};

function mockCaseDescription({ failure, branchChange, protection, unreadableReference, deletable, closedUnmerged, labels, codeBlocks: hasCodeBlocks, unreportedChecks, stack, details, editedComments, links, minimizedReply }: MockCase): string {
  if (minimizedReply) {
    return 'One comment has three replies, and the middle one is minimized.';
  }
  if (editedComments) {
    return 'This description was edited. So were two of the three comments, one by its author and one by someone else.';
  }
  if (details) {
    return detailsCaseDescriptions[details];
  }
  if (stack) {
    return stackCases[stack].description;
  }
  if (closedUnmerged) {
    return 'A pull request closed without merging, whose head branch can be deleted. Deleting it works, and a mock reset brings the branch back.';
  }
  if (unreportedChecks) {
    return 'The base branch requires checks, and none has reported yet.';
  }
  if (hasCodeBlocks) {
    return 'The conversation loads, and this post has code blocks in several languages.';
  }
  if (links) {
    return 'The conversation loads, and this post and its comment have each kind of link.';
  }
  if (labels) {
    return `The conversation loads, and its header has ${labels.length} labels.`;
  }
  if (deletable) {
    return 'A merged pull request whose head branch can be deleted. Deleting it works, and a mock reset brings the branch back.';
  }
  if (protection) {
    return protectionDescriptions[protection];
  }
  if (unreadableReference) {
    return 'The conversation loads without one cross-reference that comes from a repository you cannot read. The comments around it stay.';
  }
  if (branchChange) {
    return branchChangeDescriptions[branchChange];
  }
  if (!failure) {
    throw new Error('A mock case needs something to show, such as a failure or a branch change');
  }
  if (failure.timing === 'afterRefresh') {
    return 'This conversation loads once. After the next sync, loading it again always fails.';
  }
  switch (failure.operation) {
    case 'conversation':
      return 'Loading this conversation always fails.';
    case 'checks':
      return 'The conversation loads, and loading the checks always fails.';
    case 'details':
      return 'The conversation loads, and loading the details always fails.';
    case 'deleteRef':
      return 'Deleting the head branch always fails, and the branch stays.';
  }
}

interface MockCaseContext {
  repo: Repository;
  self: MockAuthor;
  other: MockAuthor;
  createdAt: string;
  updatedAt: string;
  description: string;
}

function referenceComment(position: string, author: MockAuthor, createdAt: string): MockTimelineItem {
  return { type: 'comment', id: `IC_mock_case_${position}`, author, createdAt, ...paragraph(`The ${position} comment, next to the hidden cross-reference.`) };
}

/** Whether the case is a pull request that the user opened and that is merged. */
function isMergedByUser({ failure, branchChange, protection, deletable, stack }: MockCase): boolean {
  return failure?.operation === 'deleteRef' || branchChange !== undefined || protection !== undefined || deletable === true || stack === 'merged' || stack === 'mergedByUser';
}

/** The pull request of a case. A Delete branch case is merged (or closed, in the one for that), by the user, with a head branch that still exists and is not the default branch: when the app offers Delete branch. */
function mockCasePullRequest(mockCase: MockCase, { repo, self, other, createdAt, description }: MockCaseContext): MockPullRequestConversation {
  const { number, title, protection, unreadableReference, closedUnmerged, unreportedChecks, stack } = mockCase;
  const merged = isMergedByUser(mockCase);
  const headRefName = `fix/mock-case-${number}`;
  const headRefOid = String(number).padStart(40, '0');
  const author = merged || closedUnmerged ? self : other;
  const caseStack = stack && stackCases[stack].stack;
  const stackEvents: MockTimelineItem[] = caseStack ? [{ type: 'added-to-stack', id: `SA_mock_case_${number}`, actor: author.login, stackNumber: caseStack.number, createdAt }] : [];
  return {
    kind: 'pullRequest',
    title,
    number,
    state: merged ? 'MERGED' : closedUnmerged ? 'CLOSED' : 'OPEN',
    isDraft: false,
    merged,
    htmlUrl: `${repo.html_url}/pull/${number}`,
    ...paragraph(description),
    author,
    createdAt,
    headRefName,
    headRefOid,
    headRef:
      stack === 'merged'
        ? null
        : {
            id: `REF_kwDOerr${String(number).padStart(6, '0')}`,
            name: headRefName,
            target: { oid: headRefOid },
            refUpdateRule: protection === 'branchProtection' ? { allowsDeletions: false } : null,
            rules: protection === 'ruleset' ? ['NON_FAST_FORWARD', 'DELETION'] : [],
          },
    headRepository: { nameWithOwner: repo.full_name, viewerPermission: 'WRITE', defaultBranchRef: { name: 'main' } },
    timeline: unreadableReference ? [referenceComment('first', other, createdAt), referenceComment('second', other, createdAt)] : stackEvents,
    requiredChecks: unreportedChecks,
    autoMerge: stack === 'autoMerge',
    stack: caseStack,
    details: mockCase.details && mockCaseDetails(mockCase.details, repo),
    checks: unreportedChecks
      ? null
      : {
          state: 'SUCCESS',
          contexts: [
            {
              __typename: 'CheckRun',
              name: 'test',
              status: 'COMPLETED',
              conclusion: 'SUCCESS',
              startedAt: createdAt,
              completedAt: createdAt,
              detailsUrl: null,
              isRequired: false,
              workflow: { name: 'CI', event: 'pull_request' },
              appName: 'GitHub Actions',
            },
          ],
        },
  };
}

function editedCaseComments({ self, other, createdAt, updatedAt }: MockCaseContext): MockTimelineItem[] {
  const comment = (name: string, author: MockAuthor, text: string, edited?: MockEdit): MockTimelineItem => ({ type: 'comment', id: `IC_mock_case_edited_${name}`, author, createdAt, ...paragraph(text), edited });
  return [
    comment('by_author', other, 'I can reproduce this on macOS 26.1 and Windows 11.', {
      at: updatedAt,
      by: other.login,
      earlier: [
        { at: createdAt, body: 'I can reproduce this on macOS 26.1.' },
        { at: createdAt, body: 'I can reproduce this.' },
      ],
    }),
    comment('never', self, 'Thanks, that narrows it down.'),
    comment('by_someone_else', other, 'The steps are in the description.', { at: updatedAt, by: self.login, earlier: [{ at: createdAt, body: 'The steps are in teh description.' }] }),
  ];
}

function minimizedReplyComments({ self, other, createdAt }: MockCaseContext): MockDiscussionComment[] {
  const comment = (name: string, author: MockAuthor, text: string): MockComment => ({ id: `DC_mock_case_minimized_${name}`, author, createdAt, ...paragraph(text) });
  return [
    {
      ...comment('parent', other, 'Should the next release include the new sync?'),
      replies: [comment('before', self, 'I can take a look tomorrow.'), { ...comment('hidden', other, 'This one is not worth reading.'), minimized: { reason: 'abuse' } }, comment('after', self, 'Rebased and pushed, please take another look.')],
    },
  ];
}

/** The conversation of a case and its notification's subject URL, as GitHub gives each type. */
function mockCaseSubject(mockCase: MockCase, context: MockCaseContext): { conversation: MockConversation; subjectUrl: string | null } {
  const { number, title, type, labels = [] } = mockCase;
  const { repo, other, createdAt, updatedAt, description } = context;
  const api = apiUrl(repo);
  const intro = paragraph(description);
  const extra = mockCase.codeBlocks ? codeBlocks : mockCase.links ? linkPost : undefined;
  const { body, bodyHtml } = extra ? { body: `${intro.body}\n\n${extra.body}`, bodyHtml: `${intro.bodyHtml}\n${extra.bodyHtml}` } : intro;
  switch (type) {
    case 'Issue': {
      const details = mockCase.details && mockCaseDetails(mockCase.details, repo);
      // The project events of an issue in a project, which the app hides without Read project changes.
      const projectEvents: MockTimelineItem[] = (details?.projects ?? [])
        .filter((project) => !project.isArchived)
        .map((project) => ({ type: 'added-to-project', id: `AP_mock_case_${number}`, actor: other.login, projectTitle: project.title, projectUrl: project.url, createdAt }));
      return {
        conversation: {
          kind: 'issue',
          title,
          number,
          state: 'OPEN',
          stateReason: null,
          status: null,
          htmlUrl: `${repo.html_url}/issues/${number}`,
          body,
          bodyHtml,
          author: other,
          createdAt,
          timeline: [
            ...labels.map((label, index): MockTimelineItem => ({ type: 'labeled', id: `LE_mock_case_${number}_${index}`, actor: other.login, label, createdAt })),
            ...projectEvents,
            ...(mockCase.editedComments ? editedCaseComments(context) : []),
            ...(mockCase.links ? [{ type: 'comment' as const, id: `IC_mock_case_${number}`, author: context.self, createdAt, ...linkComment }] : []),
          ],
          details,
          edited: mockCase.editedComments && { at: updatedAt, by: other.login, earlier: [{ at: createdAt, body: 'This description was edited.' }] },
        },
        subjectUrl: `${api}/issues/${number}`,
      };
    }
    case 'PullRequest':
      return { conversation: mockCasePullRequest(mockCase, context), subjectUrl: `${api}/pulls/${number}` };
    case 'Discussion':
      return {
        conversation: {
          kind: 'discussion',
          title,
          number,
          closed: false,
          htmlUrl: `${repo.html_url}/discussions/${number}`,
          body,
          bodyHtml,
          author: other,
          createdAt,
          updatedAt,
          labels,
          comments: mockCase.minimizedReply ? minimizedReplyComments(context) : [],
        },
        subjectUrl: null,
      };
    case 'Commit': {
      const oid = String(number).padStart(40, '0');
      return {
        conversation: { kind: 'commit', title, oid, htmlUrl: `${repo.html_url}/commit/${oid}`, messageHeadline: title, messageBody: body, messageBodyHtml: bodyHtml, author: other, committedDate: createdAt, comments: [] },
        subjectUrl: `${api}/commits/${oid}`,
      };
    }
    case 'Release': {
      const id = MOCK_CASE_THREAD_ID_BASE + number;
      const tagName = `v0.0.${number}`;
      return {
        conversation: { kind: 'release', title, id, name: title, tagName, htmlUrl: `${repo.html_url}/releases/tag/${tagName}`, bodyHtml, author: other, publishedAt: updatedAt, draft: false, prerelease: false },
        subjectUrl: `${api}/releases/${id}`,
      };
    }
    case 'CheckSuite':
      return { conversation: { kind: 'none', title }, subjectUrl: null };
  }
}

function mockCaseReason(mockCase: MockCase): string {
  if (mockCase.type === 'CheckSuite') {
    return 'ci_activity';
  }
  return isMergedByUser(mockCase) || mockCase.closedUnmerged === true ? 'author' : 'subscribed';
}

/**
 * One thread per mock case, in a public `mock-org` repository. They are fixed, with no random draws, and read, so they leave
 * the generated inbox and its unread counts unchanged.
 */
function buildMockCases(org: SimpleUser, self: MockAuthor, other: MockAuthor): { repo: Repository; threads: MockThread[] } {
  const repo = buildRepository(org, 'mock-cases', MOCK_CASES_REPO_ID, false);
  const threads = mockCases.map((mockCase, index): MockThread => {
    const { number, title, type, failure, branchChange, unreadableReference } = mockCase;
    const id = String(MOCK_CASE_THREAD_ID_BASE + number);
    const updatedMs = MOCK_CASES_NEWEST_MS - index * MINUTE_MS;
    const updatedAt = toIso(updatedMs);
    const createdAt = toIso(updatedMs - DAY_MINUTES * MINUTE_MS);
    const { conversation, subjectUrl } = mockCaseSubject(mockCase, { repo, self, other, createdAt, updatedAt, description: mockCaseDescription(mockCase) });
    const url = `https://api.github.com/notifications/threads/${id}`;
    return {
      notification: {
        id,
        repository: repo,
        subject: { title, url: subjectUrl, latest_comment_url: subjectUrl, type },
        reason: mockCaseReason(mockCase),
        unread: false,
        updated_at: updatedAt,
        last_read_at: updatedAt,
        url,
        subscription_url: `${url}/subscription`,
      },
      conversation,
      latestCommentBody: null,
      ...(failure && { failure }),
      ...(branchChange && { branchChange }),
      ...(unreadableReference && { unreadableReference }),
    };
  });
  return { repo, threads };
}

function compareThreads(a: MockThread, b: MockThread): number {
  return b.notification.updated_at.localeCompare(a.notification.updated_at) || a.notification.id.localeCompare(b.notification.id);
}

/** Bot accounts, by their GraphQL login (REST adds a `[bot]` suffix). */
const BOT_LOGINS = ['dependabot', 'renovate', 'github-actions', 'codecov'] as const;
type BotLogin = (typeof BOT_LOGINS)[number];
const BOT_THREAD_ID_BASE = 1_950_000_000;
const BOT_RELEASE_ID = 700_000_001;

export function isBotLogin(login: string): boolean {
  return BOT_LOGINS.some((bot) => bot === login);
}

function botAuthor(login: BotLogin): MockAuthor {
  return { login, avatarUrl: mockAvatarUrl(login), isBot: true };
}

interface BotPullRequestPlan {
  repo: string;
  title: string;
  author: BotLogin;
  outcome: 'open' | 'merged' | 'closed';
  unread: boolean;
  hoursAgo: number;
  comment?: { author: BotLogin; text: string };
}

const botPullRequestPlans: readonly BotPullRequestPlan[] = [
  {
    repo: 'mock-org/web-app',
    title: 'Bump vite from 5.4.1 to 5.4.2',
    author: 'dependabot',
    outcome: 'open',
    unread: true,
    hoursAgo: 3,
    comment: { author: 'codecov', text: 'Coverage is 87.2% and stays the same. All modified lines are covered by tests.' },
  },
  { repo: 'mock-org/api-server', title: 'Update dependency typescript to v5.6.3', author: 'renovate', outcome: 'merged', unread: true, hoursAgo: 9 },
  {
    repo: 'mock-org/design-system',
    title: 'Bump eslint from 9.9.0 to 9.10.0',
    author: 'dependabot',
    outcome: 'closed',
    unread: false,
    hoursAgo: 30,
    comment: { author: 'dependabot', text: 'Superseded by a newer version of eslint. This pull request is closed.' },
  },
  { repo: '{login}/side-project', title: 'ci: pin GitHub Actions to commit SHAs', author: 'github-actions', outcome: 'open', unread: true, hoursAgo: 15 },
];

function buildBotPullRequest(ctx: Context, plan: BotPullRequestPlan, index: number): MockThread {
  const fullName = plan.repo.replace('{login}', ctx.login);
  const repo = ctx.repos.find((candidate) => candidate.full_name === fullName);
  if (!repo) {
    throw new Error(`The generated repositories have no ${fullName}`);
  }
  const number = nextNumber(ctx, repo);
  const author = botAuthor(plan.author);
  const updatedMs = BASE_TIME_MS - plan.hoursAgo * HOUR_MS;
  const createdMs = updatedMs - 6 * HOUR_MS;
  const maintainer = otherUserLogins[0];
  const items: MockTimelineItem[] = [{ type: 'labeled', id: `LE_bot_${index}`, actor: author.login, label: 'dependencies', createdAt: toIso(createdMs) }];
  if (plan.comment) {
    items.push({ type: 'comment', ...buildComment(ctx, paragraph(plan.comment.text), updatedMs - HOUR_MS, botAuthor(plan.comment.author)) });
  }
  if (plan.outcome === 'merged') {
    const mergedAt = toIso(updatedMs);
    const merged: MockStateEvent = { id: nextId(ctx, 'EV'), event: 'merged', actor: maintainer, createdAt: mergedAt };
    items.push({ type: 'event', ...merged }, { type: 'event', id: `${merged.id}-closed`, event: 'closed', actor: maintainer, stateReason: 'COMPLETED', createdAt: mergedAt });
  } else if (plan.outcome === 'closed') {
    items.push({ type: 'event', id: nextId(ctx, 'EV'), event: 'closed', actor: author.login, stateReason: 'COMPLETED', createdAt: toIso(updatedMs) });
  }
  const { body, bodyHtml } = paragraph(`Automated update opened by ${plan.author}: ${plan.title}.`);
  const headRefName = `${plan.author}/${number}-${plan.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/-$/, '')}`;
  const headRefOid = hex40(createRandom(number));
  const subjectUrl = `${apiUrl(repo)}/pulls/${number}`;
  const id = String(BOT_THREAD_ID_BASE + index);
  const url = `https://api.github.com/notifications/threads/${id}`;
  const merged = plan.outcome === 'merged';
  return {
    notification: {
      id,
      repository: repo,
      subject: { title: plan.title, url: subjectUrl, latest_comment_url: subjectUrl, type: 'PullRequest' },
      reason: 'subscribed',
      unread: plan.unread,
      updated_at: toIso(updatedMs),
      last_read_at: plan.unread ? null : toIso(updatedMs),
      url,
      subscription_url: `${url}/subscription`,
    },
    conversation: {
      kind: 'pullRequest',
      title: plan.title,
      number,
      state: merged ? 'MERGED' : plan.outcome === 'closed' ? 'CLOSED' : 'OPEN',
      isDraft: false,
      merged,
      htmlUrl: `${repo.html_url}/pull/${number}`,
      body,
      bodyHtml,
      author,
      createdAt: toIso(createdMs),
      headRefName,
      headRefOid,
      headRef: merged ? null : { id: nextId(ctx, 'REF'), name: headRefName, target: { oid: headRefOid }, refUpdateRule: null, rules: [] },
      headRepository: { nameWithOwner: repo.full_name, viewerPermission: 'WRITE', defaultBranchRef: { name: 'main' } },
      timeline: items,
      checks: {
        state: 'SUCCESS',
        contexts: ['lint', 'test-webview'].map((name, jobIndex) => ({
          __typename: 'CheckRun',
          name,
          status: 'COMPLETED',
          conclusion: 'SUCCESS',
          startedAt: toIso(createdMs),
          completedAt: toIso(createdMs + 4 * MINUTE_MS),
          detailsUrl: `${repo.html_url}/actions/runs/${BOT_THREAD_ID_BASE + index}/job/${jobIndex + 1}`,
          isRequired: false,
          workflow: { name: 'CI', event: 'pull_request' },
          appName: 'GitHub Actions',
        })),
      },
    },
    latestCommentBody: plan.comment?.text ?? null,
  };
}

function buildBotRelease(ctx: Context, index: number): MockThread {
  const fullName = `${ctx.login}/side-project`;
  const repo = ctx.repos.find((candidate) => candidate.full_name === fullName);
  if (!repo) {
    throw new Error(`The generated repositories have no ${fullName}`);
  }
  const tagName = 'v1.9.0';
  const name = `${tagName} - Automated release`;
  const id = String(BOT_THREAD_ID_BASE + index);
  const url = `https://api.github.com/notifications/threads/${id}`;
  const updatedMs = BASE_TIME_MS - 20 * HOUR_MS;
  return {
    notification: {
      id,
      repository: repo,
      subject: { title: name, url: `${apiUrl(repo)}/releases/${BOT_RELEASE_ID}`, latest_comment_url: null, type: 'Release' },
      reason: 'subscribed',
      unread: true,
      updated_at: toIso(updatedMs),
      last_read_at: null,
      url,
      subscription_url: `${url}/subscription`,
    },
    conversation: {
      kind: 'release',
      title: name,
      id: BOT_RELEASE_ID,
      name,
      tagName,
      htmlUrl: `${repo.html_url}/releases/tag/${tagName}`,
      bodyHtml: paragraphHtml('Published by the release workflow.'),
      author: botAuthor('github-actions'),
      publishedAt: toIso(updatedMs),
      draft: false,
      prerelease: false,
    },
    latestCommentBody: null,
  };
}

const botCommentTexts: Record<'github-actions' | 'codecov', string[]> = {
  'github-actions': ['This has been automatically marked as stale because it has had no recent activity.', 'Benchmark results are in. No significant change compared with main.'],
  codecov: ['Coverage is 87.2% and stays the same. All modified lines are covered by tests.'],
};

/**
 * Appends bot-opened pull requests and a bot-published release, and puts a bot comment after an early comment of three human threads.
 * It draws nothing from the seeded streams, so every earlier thread keeps its ids and values. Run it before the mock cases.
 */
function addBotActivity(ctx: Context, threads: MockThread[]) {
  const commentPlans: { kind: 'pullRequest' | 'issue'; author: 'github-actions' | 'codecov'; text: string }[] = [
    { kind: 'pullRequest', author: 'github-actions', text: botCommentTexts['github-actions'][1] },
    { kind: 'pullRequest', author: 'codecov', text: botCommentTexts.codecov[0] },
    { kind: 'issue', author: 'github-actions', text: botCommentTexts['github-actions'][0] },
  ];
  /** The position after the first comment or review that has a later comment or review and a gap of over a second before the next item, or 0. */
  const slotAfterComment = (timeline: MockTimelineItem[]) =>
    timeline.findIndex(
      (item, index) => (item.type === 'comment' || item.type === 'review') && timeline.slice(index + 1).some(({ type }) => type === 'comment' || type === 'review') && Date.parse(item.createdAt) + SECOND_MS < Date.parse(timeline[index + 1].createdAt)
    ) + 1;
  for (const plan of commentPlans) {
    // A small inbox may have no thread to carry the comment.
    const target = threads.find(
      ({ conversation }) =>
        conversation.kind === plan.kind &&
        !conversation.author.isBot &&
        !('timeline' in conversation && conversation.timeline.some((item) => item.type === 'comment' && item.author.isBot)) &&
        'timeline' in conversation &&
        slotAfterComment(conversation.timeline) > 0
    );
    if (target?.conversation.kind !== 'pullRequest' && target?.conversation.kind !== 'issue') {
      continue;
    }
    const { timeline } = target.conversation;
    const slot = slotAfterComment(timeline);
    const createdAtMs = Date.parse(timeline[slot - 1].createdAt) + SECOND_MS;
    timeline.splice(slot, 0, { type: 'comment', ...buildComment(ctx, paragraph(plan.text), createdAtMs, botAuthor(plan.author)) });
  }
  const added = [...botPullRequestPlans.map((plan, index) => buildBotPullRequest(ctx, plan, index)), buildBotRelease(ctx, botPullRequestPlans.length)];
  threads.push(...added);
  threads.sort(compareThreads);
}

/** A CI notification, which names its run's workflow and branch only in its title. */
export function buildCiThread(id: string, repository: Repository, { workflow, outcome, branch }: { workflow: string; outcome: 'succeeded' | 'failed'; branch: string }, updatedAt: string): MockThread {
  const title = `${workflow} workflow run ${outcome} for ${branch} branch`;
  const url = `https://api.github.com/notifications/threads/${id}`;
  return {
    notification: { id, repository, subject: { title, url: null, latest_comment_url: null, type: 'CheckSuite' }, reason: 'ci_activity', unread: true, updated_at: updatedAt, last_read_at: null, url, subscription_url: `${url}/subscription` },
    conversation: { kind: 'none', title },
    latestCommentBody: null,
  };
}

/** Puts a pull request on the branch and commit of its run. */
function moveToRunBranch(conversation: MockPullRequestConversation, headRefName: string, headRefOid: string) {
  conversation.headRefName = headRefName;
  conversation.headRefOid = headRefOid;
  if (conversation.headRef) {
    conversation.headRef.name = headRefName;
    conversation.headRef.target.oid = headRefOid;
  }
  for (const item of conversation.timeline) {
    if (item.type === 'force-pushed') {
      item.refName = headRefName;
    }
  }
  markHeadCommit(conversation);
}

const CI_ONLY_SEED = 812_345_671;
const CI_ONLY_THREAD_ID = '1960000000';
const CI_ONLY_NOTIFIED_MS = BASE_TIME_MS - 3 * HOUR_MS;

/**
 * Sets up the two pull requests of the signed-in user that CI notifications belong to. The seeded failed run's one is `failing`,
 * which moves to that run's branch and commit, and has workflows that wait for approval. The other is added here, with a failed
 * run, its CI notification, and no notification of its own. A second one, with waiting workflows and no notification at all,
 * comes with it. It draws nothing from the seeded streams, so every earlier thread keeps its ids and values.
 */
function addCiPullRequests(ctx: Context, inbox: Pick<MockInbox, 'threads' | 'workflowRuns' | 'workflowJobs'>, failing: MockThread | undefined): MockRepositoryPullRequest[] {
  const { threads, workflowRuns } = inbox;
  // A small inbox may have no seeded run, or no pull request of the user's beside it.
  if (failing?.conversation.kind === 'pullRequest' && failing.conversation.author.login === ctx.login) {
    const { full_name } = failing.notification.repository;
    const run = workflowRuns.find(
      (candidate) => candidate.repository.full_name === full_name && candidate.name === seededCi.one.workflow && candidate.head_branch === CI_PULL_REQUEST_BRANCH && candidate.conclusion === 'failure' && candidate.triggering_actor?.login === ctx.login
    );
    if (run) {
      moveToRunBranch(failing.conversation, CI_PULL_REQUEST_BRANCH, run.head_sha);
      failing.conversation.workflowsWaitingSince = run.created_at;
    }
  }

  const repository = ctx.repos.find((repo) => repo.owner.login === ctx.login && !repo.private);
  if (!repository) {
    throw new Error('The signed-in user has no public repository');
  }
  const r = createRandom(CI_ONLY_SEED);
  const number = nextNumberIn({ threads, unlistedPullRequests: [] }, repository.full_name);
  const title = 'feat: export the list as CSV';
  const headRefOid = hex40(r);
  const htmlUrl = `${repository.html_url}/pull/${number}`;
  const author = selfAuthor(ctx);
  const committedAt = toIso(CI_ONLY_NOTIFIED_MS - 30 * MINUTE_MS);
  const conversation: MockPullRequestConversation = {
    kind: 'pullRequest',
    title,
    number,
    state: 'OPEN',
    isDraft: false,
    merged: false,
    htmlUrl,
    ...pullRequestPost(r, null),
    author,
    createdAt: toIso(CI_ONLY_NOTIFIED_MS - 2 * HOUR_MS),
    updatedAt: committedAt,
    headRefName: CI_ONLY_BRANCH,
    headRefOid,
    headRef: { id: 'REF_ci_only', name: CI_ONLY_BRANCH, target: { oid: headRefOid }, refUpdateRule: null, rules: [] },
    headRepository: { nameWithOwner: repository.full_name, viewerPermission: 'WRITE', defaultBranchRef: { name: 'main' } },
    timeline: [{ type: 'commit', id: 'PRC_ci_only', abbreviatedOid: headRefOid.slice(0, 7), htmlUrl: `${htmlUrl}/commits/${headRefOid}`, headline: title, author, authorName: author.login, createdAt: committedAt }],
  };
  setCheckStatus(conversation, 'failing');
  const workflow = 'Package';
  addWorkflowRun(inbox, r, { repository, workflow, branch: CI_ONLY_BRANCH, event: 'pull_request', headSha: headRefOid, conclusion: 'failure', actor: ctx.login, finishedMs: CI_ONLY_NOTIFIED_MS - 20 * SECOND_MS });
  threads.push(buildCiThread(CI_ONLY_THREAD_ID, repository, { workflow, outcome: 'failed', branch: CI_ONLY_BRANCH }, toIso(CI_ONLY_NOTIFIED_MS)));
  threads.sort(compareThreads);
  const ciOnly = { repository, conversation };
  const waitingNumber = nextNumberIn({ threads, unlistedPullRequests: [ciOnly] }, repository.full_name);
  return [ciOnly, buildWaitingPullRequest(ctx, repository, waitingNumber)];
}

const WAITING_ONLY_SEED = 539_118_027;
const WAITING_ONLY_COMMITTED_MS = BASE_TIME_MS - 2 * HOUR_MS;

/**
 * A pull request of the signed-in user whose workflows wait for approval, with no notification. GitHub reports no check status
 * and no run while every workflow waits. It draws nothing from the seeded streams.
 */
function buildWaitingPullRequest(ctx: Context, repository: Repository, number: number): MockRepositoryPullRequest {
  const r = createRandom(WAITING_ONLY_SEED);
  const title = "feat: follow the system's dark mode";
  const headRefOid = hex40(r);
  const htmlUrl = `${repository.html_url}/pull/${number}`;
  const author = selfAuthor(ctx);
  const committedAt = toIso(WAITING_ONLY_COMMITTED_MS);
  const conversation: MockPullRequestConversation = {
    kind: 'pullRequest',
    title,
    number,
    state: 'OPEN',
    isDraft: false,
    merged: false,
    htmlUrl,
    ...pullRequestPost(r, null),
    author,
    createdAt: toIso(WAITING_ONLY_COMMITTED_MS - HOUR_MS),
    updatedAt: committedAt,
    headRefName: WAITING_ONLY_BRANCH,
    headRefOid,
    headRef: { id: 'REF_waiting_only', name: WAITING_ONLY_BRANCH, target: { oid: headRefOid }, refUpdateRule: null, rules: [] },
    headRepository: { nameWithOwner: repository.full_name, viewerPermission: 'WRITE', defaultBranchRef: { name: 'main' } },
    timeline: [{ type: 'commit', id: 'PRC_waiting_only', abbreviatedOid: headRefOid.slice(0, 7), htmlUrl: `${htmlUrl}/commits/${headRefOid}`, headline: title, author, authorName: author.login, createdAt: committedAt }],
    workflowsWaitingSince: committedAt,
  };
  return { repository, conversation };
}

const MANUAL_RUN_SEED = 274_906_153;
const MANUAL_RUN_THREAD_ID = '1960000001';
const MANUAL_RUN_NOTIFIED_MS = BASE_TIME_MS - 4 * HOUR_MS;

/**
 * Adds a failed run that the signed-in user started by hand from the Actions tab, and its CI notification. Its commit is on no
 * pull request, so the thread stays a workflow run. It draws nothing from the seeded streams, so every earlier thread keeps its
 * ids and values.
 */
function addManualRun(ctx: Context, inbox: Pick<MockInbox, 'threads' | 'workflowRuns' | 'workflowJobs'>) {
  const repository = ctx.repos.find((repo) => repo.owner.login === ctx.login && !repo.private);
  if (!repository) {
    throw new Error('The signed-in user has no public repository');
  }
  const r = createRandom(MANUAL_RUN_SEED);
  const workflow = 'Publish';
  const branch = 'main';
  addWorkflowRun(inbox, r, { repository, workflow, branch, event: 'workflow_dispatch', headSha: hex40(r), conclusion: 'failure', actor: ctx.login, finishedMs: MANUAL_RUN_NOTIFIED_MS - 20 * SECOND_MS });
  inbox.threads.push(buildCiThread(MANUAL_RUN_THREAD_ID, repository, { workflow, outcome: 'failed', branch }, toIso(MANUAL_RUN_NOTIFIED_MS)));
  inbox.threads.sort(compareThreads);
}

/** Offsets the seed of the stream `addReviews` draws from, so it never repeats another stream. */
const REVIEWS_SEED_OFFSET = 982_451_653;
const REVIEWED_PULL_REQUEST_SHARE = 0.7;
const addedReviewStates: readonly MockReviewState[] = ['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED'];

/**
 * Adds a review to enough pull requests that `REVIEWED_PULL_REQUEST_SHARE` of them have one, taking each state in turn.
 * Each review goes before the first comment, so the newest activity stays the same. A pull request with no comments gets none.
 * It draws from its own random stream and runs after every pass that draws or takes ids, so the rest of the inbox stays the same for a seed.
 */
function addReviews(r: Random, ctx: Context, threads: MockThread[]) {
  const reviewCtx: Context = { ...ctx, r };
  const pullRequests = threads.flatMap(({ conversation }) => (conversation.kind === 'pullRequest' ? [conversation] : []));
  const unreviewed = pullRequests.filter(({ timeline }) => !timeline.some(({ type }) => type === 'review'));
  const candidates = unreviewed.filter(({ timeline }) => timeline.some(({ type }) => type === 'comment'));
  const missing = Math.ceil(pullRequests.length * REVIEWED_PULL_REQUEST_SHARE) - (pullRequests.length - unreviewed.length);
  distinct(r, candidates, Math.min(Math.max(missing, 0), candidates.length)).forEach((conversation, index) => {
    const { timeline } = conversation;
    const slot = timeline.findIndex(({ type }) => type === 'comment');
    const previousAt = slot > 0 ? timeline[slot - 1].createdAt : conversation.createdAt;
    const createdAtMs = between(Date.parse(previousAt), Date.parse(timeline[slot].createdAt), 0.5);
    // GitHub does not let an author approve or request changes on their own pull request.
    const reviewer = toAuthor(r.pick(ctx.users.filter(({ login }) => login !== conversation.author.login)));
    const comment = buildComment(reviewCtx, paragraph(r.pick(genericBodies)), createdAtMs, reviewer);
    const comments = buildReviewComments(reviewCtx, reviewer, createdAtMs, r.int(1, 4), null);
    timeline.splice(slot, 0, { type: 'review', ...comment, state: addedReviewStates[index % addedReviewStates.length], comments });
  });
}

/**
 * Makes whoever opened an issue, pull request, or discussion write its newest comment, so the app has many threads with a
 * comment from the author. It skips the user's own threads, where that would change what counts as unread, and bot-opened
 * ones. It draws nothing from the seeded streams.
 */
function addAuthorReplies(threads: MockThread[], login: string) {
  for (const { conversation } of threads) {
    if (conversation.kind !== 'issue' && conversation.kind !== 'pullRequest' && conversation.kind !== 'discussion') {
      continue;
    }
    const { author } = conversation;
    if (author.login === login || author.isBot) {
      continue;
    }
    const newest = conversation.kind === 'discussion' ? conversation.comments.at(-1) : conversation.timeline.filter((item) => item.type === 'comment').at(-1);
    if (newest !== undefined) {
      newest.author = author;
    }
  }
}

export function generateInbox({ seed = 1, threadCount = 200, login, userId, teams = ['mock-org/frontend', 'mock-org/backend', 'mock-org/platform'], mockCases: withMockCases = false }: GenerateInboxOptions): MockInbox {
  const r = createRandom(seed);
  const repos = buildRepositories(r, login);
  const users = otherUserLogins.map((name) => buildUser(name, r.int(1_000_000, 9_999_999)));
  const ctx: Context = { r, login, teams, repos, users, numbers: new Map(), releases: new Map(), idCounter: 0, ciThreads: [] };

  const threads = Array.from({ length: threadCount }, (_, index) => buildThread(ctx, index)).sort(compareThreads);
  addPullRequestActivity(createRandom(seed + PULL_REQUEST_ACTIVITY_SEED_OFFSET), ctx, threads);
  addConversationEvents(createRandom(seed + CONVERSATION_EVENTS_SEED_OFFSET), threads);
  addReferences(createRandom(seed + REFERENCES_SEED_OFFSET), threads);
  addLifecycleEvents(createRandom(seed + LIFECYCLE_EVENTS_SEED_OFFSET), threads);
  addDuplicatesAndDetails(createRandom(seed + DUPLICATES_SEED_OFFSET), threads);
  addMinimizedComments(createRandom(seed + MINIMIZED_SEED_OFFSET), threads);
  addProjectEvents(createRandom(seed + PROJECTS_SEED_OFFSET), threads);
  addIssueStructureEvents(createRandom(seed + ISSUE_STRUCTURE_SEED_OFFSET), threads);
  addBranchAndQueueEvents(createRandom(seed + BRANCH_AND_QUEUE_SEED_OFFSET), threads);
  addBlockingAndHousekeepingEvents(createRandom(seed + BLOCKING_SEED_OFFSET), threads);
  addDeploymentAndPinEvents(createRandom(seed + DEPLOYMENT_SEED_OFFSET), threads);
  addArchiveEvents(createRandom(seed + ARCHIVE_SEED_OFFSET), threads);
  addLabelBursts(createRandom(seed + LABEL_BURST_SEED_OFFSET), threads);
  addRepositoryLabels(createRandom(seed + REPOSITORY_LABELS_SEED_OFFSET), threads);
  const failing = addPullRequestChecks(createRandom(seed + PULL_REQUEST_CHECKS_SEED_OFFSET), ctx, threads);

  const { workflowRuns, workflowJobs } = buildWorkflowRuns(createRandom(seed + WORKFLOW_RUN_SEED_OFFSET), ctx, threads);
  let unlistedPullRequests: MockRepositoryPullRequest[] = [];
  // An empty inbox stays empty.
  if (threadCount > 0) {
    addBotActivity(ctx, threads);
    unlistedPullRequests = addCiPullRequests(ctx, { threads, workflowRuns, workflowJobs }, failing);
    addReviews(createRandom(seed + REVIEWS_SEED_OFFSET), ctx, threads);
    addManualRun(ctx, { threads, workflowRuns, workflowJobs });
    addAuthorReplies(threads, login);
  }

  // Added last: the seeded passes walk `threads` and `ctx.repos` and draw as they go, so a case placed earlier would change the
  // generated threads, and a pass run after would change the fixed cases.
  if (withMockCases) {
    const org = repos.find((repo) => repo.owner.login === 'mock-org')?.owner;
    if (!org) {
      throw new Error('The generated repositories have no mock-org owner');
    }
    const cases = buildMockCases(org, toAuthor(buildUser(login, userId)), toAuthor(users[0]));
    repos.push(cases.repo);
    threads.push(...cases.threads);
  }

  return {
    user: buildUser(login, userId),
    teams: [...teams],
    repos,
    threads,
    workflowRuns,
    workflowJobs,
    unlistedPullRequests,
  };
}
