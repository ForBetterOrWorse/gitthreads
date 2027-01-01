import { http, HttpResponse, type RequestHandler } from 'msw';
import {
  addWorkflowRun,
  buildCiThread,
  CI_ONLY_BRANCH,
  CI_PULL_REQUEST_BRANCH,
  MOCK_CASES_REPO,
  nextNumberIn,
  openingLabels,
  pullRequestsOf,
  setCheckStatus,
  showsCheckStatus,
  type MockAuthor,
  type MockCheckStatus,
  type MockComment,
  type MockInbox,
  type MockIssueConversation,
  type MockNotification,
  type MockPullRequestConversation,
  type MockThread,
  deployReviewTitle,
} from './data/generate-inbox';
import { mockAvatarUrl } from './data/avatar';
import { paragraphHtml } from './data/markdown';
import { issuePost, pullRequestPost } from './data/posts';
import { createRandom } from './data/random';
import { expireAccessTokens } from './handlers/oauth';
import { type AccountName, accountNames, defaultTickAccounts, isAccountName } from './accounts';
import { type AccountData, accountDeviceOutcomes, deviceOutcomes, githubStatusStates, isDeviceOutcome, isGithubStatusState, isScenario, type MockState, nextUpdateTime } from './mock-state';

export const tickKinds = [
  'new',
  'new-pr',
  'mention',
  'team-mention',
  'comment-without-mention',
  'comment',
  'approval',
  'close-issue',
  'label',
  'push',
  'own-push',
  'team-review-request',
  'checks',
  'draft',
  'ci-failed',
  'ci-succeeded',
  'ci-passed',
  'ci-merged',
  'own-merge',
  'workflows-approved',
] as const;

export type TickKind = (typeof tickKinds)[number];

export function isTickKind(value: unknown): value is TickKind {
  return typeof value === 'string' && (tickKinds as readonly string[]).includes(value);
}

type Repository = MockInbox['repos'][number];
type CommentThread = MockThread & { conversation: { kind: 'issue' | 'pullRequest' | 'discussion' } };

const FIRST_TICK_ID = 3_000_000_000;
const TICK_AUTHOR: MockAuthor = { login: 'mock-tick', avatarUrl: mockAvatarUrl('mock-tick') };
const PLAIN_COMMENT = 'Thanks, I pushed an update that addresses the feedback.';
const MENTION_BODIES = {
  mention: (handle: string) => `Hey @${handle}, could you take another look at this?`,
  team: (handle: string) => `@${handle} can someone verify this approach?`,
};

class TickError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
  }
}

function isCommentThread(thread: MockThread): thread is CommentThread {
  const { kind } = thread.conversation;
  return kind === 'issue' || kind === 'pullRequest' || kind === 'discussion';
}

function oldestFirst(a: MockThread, b: MockThread): number {
  return a.notification.updated_at.localeCompare(b.notification.updated_at) || a.notification.id.localeCompare(b.notification.id);
}

function nextThreadId(data: AccountData): string {
  const highest = data.inbox.threads.reduce((max, thread) => Math.max(max, Number(thread.notification.id) || 0), FIRST_TICK_ID - 1);
  return String(highest + 1);
}

/** A repository for a new thread. The mock-cases repository holds only its fixed cases, so a tick never lands there. */
function pickRepository(data: AccountData): Repository {
  const repos = data.inbox.repos.filter((repo) => repo.full_name !== MOCK_CASES_REPO);
  const open = repos.filter((repo) => !repo.private);
  const pool = open.length > 0 ? open : repos;
  return pool[data.version % pool.length];
}

function buildComment(data: AccountData, threadId: string, body: string, createdAt: string): MockComment {
  return { id: `IC_tick_${data.version}_${threadId}`, author: TICK_AUTHOR, createdAt, body, bodyHtml: paragraphHtml(body) };
}

function toFront(data: AccountData, thread: MockThread): void {
  const { threads } = data.inbox;
  const index = threads.indexOf(thread);
  if (index > 0) {
    threads.splice(index, 1);
    threads.unshift(thread);
  }
}

function bump(thread: MockThread, updatedAt: string): void {
  if (thread.conversation.kind === 'pullRequest') {
    thread.conversation.updatedAt = updatedAt;
  }
  thread.notification = { ...thread.notification, unread: true, updated_at: updatedAt };
}

function appendComment(data: AccountData, thread: CommentThread, body: string, updatedAt: string): void {
  const comment = buildComment(data, thread.notification.id, body, updatedAt);
  const { conversation } = thread;
  if (conversation.kind === 'discussion') {
    conversation.comments.push({ ...comment, replies: [] });
    conversation.updatedAt = updatedAt;
  } else {
    conversation.timeline.push({ type: 'comment', ...comment });
  }
  thread.latestCommentBody = body;
  bump(thread, updatedAt);
  if (conversation.kind !== 'discussion') {
    const subject = { ...thread.notification.subject, latest_comment_url: `https://api.github.com/repos/${thread.notification.repository.full_name}/issues/comments/${thread.notification.id}` };
    thread.notification = { ...thread.notification, subject };
  }
}

function buildNotification(id: string, repo: Repository, reason: string, subject: MockNotification['subject'], updatedAt: string): MockNotification {
  const url = `https://api.github.com/notifications/threads/${id}`;
  return { id, repository: repo, subject, reason, unread: true, updated_at: updatedAt, last_read_at: null, url, subscription_url: `${url}/subscription` };
}

/** Offsets the seed of the labels a tick's new thread is opened with, so they don't follow the draws of its post. */
const TICK_LABELS_SEED_OFFSET = 1_000_003;

/** `labeled` events for the labels a tick's new issue or pull request is opened with. */
function tickLabels(data: AccountData, threadId: string, createdAt: string) {
  return openingLabels(createRandom(data.version + TICK_LABELS_SEED_OFFSET), `LE_tick_open_${threadId}`, TICK_AUTHOR.login, createdAt);
}

/** An issue opened at `updatedAt`. With a comment, the comment arrives at the same time and the notification points at it. */
function addIssueThread(data: AccountData, reason: string, comment: string | null, updatedAt: string): MockThread {
  const id = nextThreadId(data);
  const repo = pickRepository(data);
  const number = nextNumberIn(data.inbox, repo.full_name);
  const title = `Update from mock tick ${number}`;
  const apiUrl = `https://api.github.com/repos/${repo.full_name}`;
  const subjectUrl = `${apiUrl}/issues/${number}`;
  const thread: MockThread = {
    notification: buildNotification(id, repo, reason, { title, url: subjectUrl, latest_comment_url: comment === null ? subjectUrl : `${apiUrl}/issues/comments/${id}`, type: 'Issue' }, updatedAt),
    conversation: {
      kind: 'issue',
      title,
      number,
      state: 'OPEN',
      stateReason: null,
      status: null,
      htmlUrl: `${repo.html_url}/issues/${number}`,
      ...issuePost(createRandom(data.version)),
      author: TICK_AUTHOR,
      createdAt: updatedAt,
      timeline: [...tickLabels(data, id, updatedAt), ...(comment === null ? [] : [{ type: 'comment' as const, ...buildComment(data, id, comment, updatedAt) }])],
    },
    latestCommentBody: comment,
  };
  data.inbox.threads.unshift(thread);
  return thread;
}

/** A pull request opened at `updatedAt` in a watched repository, with its description as the only entry. */
function addPullRequestThread(data: AccountData, updatedAt: string): MockThread {
  const id = nextThreadId(data);
  const repo = pickRepository(data);
  const number = nextNumberIn(data.inbox, repo.full_name);
  const title = `feat: change from mock tick ${number}`;
  const subjectUrl = `https://api.github.com/repos/${repo.full_name}/pulls/${number}`;
  const headRefName = `feat/mock-tick-${number}`;
  const headRefOid = id.padStart(40, '0');
  const thread: MockThread = {
    notification: buildNotification(id, repo, 'subscribed', { title, url: subjectUrl, latest_comment_url: subjectUrl, type: 'PullRequest' }, updatedAt),
    conversation: {
      kind: 'pullRequest',
      title,
      number,
      state: 'OPEN',
      isDraft: false,
      merged: false,
      htmlUrl: `${repo.html_url}/pull/${number}`,
      ...pullRequestPost(createRandom(data.version)),
      author: TICK_AUTHOR,
      createdAt: updatedAt,
      headRefName,
      headRefOid,
      headRef: { id: `REF_tick_${id}`, name: headRefName, target: { oid: headRefOid }, refUpdateRule: null, rules: [] },
      headRepository: { nameWithOwner: repo.full_name, viewerPermission: 'WRITE', defaultBranchRef: { name: 'main' } },
      timeline: tickLabels(data, id, updatedAt),
    },
    latestCommentBody: null,
  };
  data.inbox.threads.unshift(thread);
  return thread;
}

function addApprovalThread(data: AccountData, updatedAt: string): MockThread {
  const repo = pickRepository(data);
  const title = deployReviewTitle(TICK_AUTHOR.login);
  const thread: MockThread = {
    notification: buildNotification(nextThreadId(data), repo, 'approval_requested', { title, url: null, latest_comment_url: null, type: 'WorkflowRun' }, updatedAt),
    conversation: { kind: 'none', title },
    latestCommentBody: null,
  };
  data.inbox.threads.unshift(thread);
  return thread;
}

function mentionHandle(data: AccountData, reason: 'mention' | 'team_mention'): string {
  if (reason === 'mention') {
    return data.inbox.user.login;
  }
  const { teams } = data.inbox;
  if (teams.length === 0) {
    throw new TickError('The inbox has no teams to mention', 409);
  }
  return teams[data.version % teams.length];
}

function mentionTick(data: AccountData, reason: 'mention' | 'team_mention', updatedAt: string): MockThread {
  const handle = mentionHandle(data, reason);
  const body = reason === 'mention' ? MENTION_BODIES.mention(handle) : MENTION_BODIES.team(handle);
  const target = data.inbox.threads.filter((thread): thread is CommentThread => thread.notification.reason === reason && isCommentThread(thread)).sort(oldestFirst)[0];
  if (!target) {
    return addIssueThread(data, reason, body, updatedAt);
  }
  appendComment(data, target, body, updatedAt);
  toFront(data, target);
  return target;
}

function hasMention(data: AccountData, thread: MockThread): boolean {
  const body = thread.latestCommentBody ?? '';
  return [data.inbox.user.login, ...data.inbox.teams].some((handle) => body.includes(`@${handle}`));
}

function commentWithoutMentionTick(data: AccountData, updatedAt: string): MockThread {
  const candidates = data.inbox.threads.filter((thread): thread is CommentThread => (thread.notification.reason === 'mention' || thread.notification.reason === 'team_mention') && isCommentThread(thread));
  const target = candidates.filter((thread) => hasMention(data, thread)).sort(oldestFirst)[0] ?? candidates.sort(oldestFirst)[0];
  if (!target) {
    throw new TickError('The inbox has no mention thread to update', 409);
  }
  appendComment(data, target, PLAIN_COMMENT, updatedAt);
  toFront(data, target);
  return target;
}

/** The newest issue, pull request, or discussion outside the mock-cases repository: the top one in the app's list after a `new` or `new-pr` tick. */
function commentOnNewestTick(data: AccountData, updatedAt: string): MockThread {
  const target = data.inbox.threads
    .filter((thread): thread is CommentThread => isCommentThread(thread) && thread.notification.repository.full_name !== MOCK_CASES_REPO)
    .sort(oldestFirst)
    .at(-1);
  if (!target) {
    throw new TickError('The inbox has no issue, pull request, or discussion to update', 409);
  }
  appendComment(data, target, PLAIN_COMMENT, updatedAt);
  toFront(data, target);
  return target;
}

/** Closes the newest open issue that someone else opened and that isn't a mention thread, as that person closing it. Auto-done keeps mention threads in the inbox, so one would show nothing. */
function closeIssueTick(data: AccountData, updatedAt: string): MockThread {
  const { login } = data.inbox.user;
  const target = data.inbox.threads
    .filter((thread): thread is MockThread & { conversation: MockIssueConversation } => {
      const { conversation, notification } = thread;
      return (
        conversation.kind === 'issue' && conversation.state === 'OPEN' && conversation.author.login !== login && notification.repository.full_name !== MOCK_CASES_REPO && notification.reason !== 'mention' && notification.reason !== 'team_mention'
      );
    })
    .sort(oldestFirst)
    .at(-1);
  if (!target) {
    throw new TickError('The inbox has no open issue that someone else opened', 409);
  }
  const { conversation } = target;
  conversation.state = 'CLOSED';
  conversation.stateReason = 'COMPLETED';
  conversation.status = null;
  conversation.timeline.push({ type: 'event', id: `EV_tick_${data.version}_${target.notification.id}`, event: 'closed', actor: TICK_AUTHOR.login, stateReason: 'COMPLETED', createdAt: updatedAt });
  bump(target, updatedAt);
  toFront(data, target);
  return target;
}

type PullRequestThread = MockThread & { conversation: MockPullRequestConversation };

/** The newest issue or pull request outside the mock-cases repository, the one a tick on the top row changes. */
function newestWithTimeline(data: AccountData): MockThread & { conversation: MockIssueConversation | MockPullRequestConversation } {
  const target = data.inbox.threads
    .filter(
      (thread): thread is MockThread & { conversation: MockIssueConversation | MockPullRequestConversation } =>
        (thread.conversation.kind === 'issue' || thread.conversation.kind === 'pullRequest') && thread.notification.repository.full_name !== MOCK_CASES_REPO
    )
    .sort(oldestFirst)
    .at(-1);
  if (!target) {
    throw new TickError('The inbox has no issue or pull request to update', 409);
  }
  return target;
}

function newestPullRequest(data: AccountData): PullRequestThread {
  const target = data.inbox.threads
    .filter((thread): thread is PullRequestThread => thread.conversation.kind === 'pullRequest' && thread.notification.repository.full_name !== MOCK_CASES_REPO)
    .sort(oldestFirst)
    .at(-1);
  if (!target) {
    throw new TickError('The inbox has no pull request to update', 409);
  }
  return target;
}

/** Adds a label to the newest issue or pull request. A label is housekeeping: the thread's `updated_at` moves and nothing a person would read arrives. */
function labelTick(data: AccountData, updatedAt: string): MockThread {
  const target = newestWithTimeline(data);
  target.conversation.timeline.push({ type: 'labeled', id: `LE_tick_${data.version}_${target.notification.id}`, actor: TICK_AUTHOR.login, label: 'mock-tick', createdAt: updatedAt });
  bump(target, updatedAt);
  toFront(data, target);
  return target;
}

/** Pushes one commit to the newest pull request, as someone else or as the signed-in user. */
function pushTick(data: AccountData, updatedAt: string, byUser: boolean): MockThread {
  const target = newestPullRequest(data);
  const { conversation } = target;
  const { login } = data.inbox.user;
  const author: MockAuthor = byUser ? { login, avatarUrl: mockAvatarUrl(login) } : TICK_AUTHOR;
  const oid = `${data.version.toString(16)}${Number(target.notification.id).toString(16)}`.padStart(40, 'f');
  const abbreviatedOid = oid.slice(0, 7);
  conversation.headRefOid = oid;
  if (conversation.headRef) {
    conversation.headRef.target.oid = oid;
  }
  conversation.timeline.push({
    type: 'commit',
    id: `PRC_tick_${data.version}_${target.notification.id}`,
    abbreviatedOid,
    htmlUrl: `${conversation.htmlUrl}/commits/${oid}`,
    headline: 'Address review feedback',
    author,
    authorName: author.login,
    createdAt: updatedAt,
  });
  bump(target, updatedAt);
  toFront(data, target);
  return target;
}

/** Asks a team for a review of the newest pull request. A request aimed at a team is housekeeping for the signed-in user. */
function teamReviewRequestTick(data: AccountData, updatedAt: string): MockThread {
  const { teams } = data.inbox;
  if (teams.length === 0) {
    throw new TickError('The inbox has no teams to request', 409);
  }
  const target = newestPullRequest(data);
  target.conversation.timeline.push({ type: 'review-requested', id: `RRE_tick_${data.version}_${target.notification.id}`, actor: TICK_AUTHOR.login, reviewer: { kind: 'team', slug: teams[data.version % teams.length] }, createdAt: updatedAt });
  bump(target, updatedAt);
  toFront(data, target);
  return target;
}

/** The status each `checks` tick moves a pull request to, from the one it has. */
const NEXT_CHECK_STATUS: Record<MockCheckStatus, MockCheckStatus> = { passing: 'failing', failing: 'running', running: 'none', none: 'passing' };

function checkStatusOf({ checks }: MockPullRequestConversation): MockCheckStatus {
  if (!checks) {
    return 'none';
  }
  if (checks.state === 'SUCCESS') {
    return 'passing';
  }
  return checks.state === 'FAILURE' || checks.state === 'ERROR' ? 'failing' : 'running';
}

function newestWithCheckStatus(data: AccountData): PullRequestThread {
  const { login } = data.inbox.user;
  const target = data.inbox.threads
    .filter((thread): thread is PullRequestThread => thread.conversation.kind === 'pullRequest' && thread.notification.repository.full_name !== MOCK_CASES_REPO && showsCheckStatus(thread.conversation, thread.notification.repository.full_name, login))
    .sort(oldestFirst)
    .at(-1);
  if (!target) {
    throw new TickError('The inbox has no pull request that shows a check status', 409);
  }
  return target;
}

/**
 * Moves the checks of the newest pull request whose row shows a status to the next one. As on GitHub, the notification and the
 * listing stay as they are, so the app learns of it only by asking for the status.
 */
function checksTick(data: AccountData): MockThread {
  const target = newestWithCheckStatus(data);
  setCheckStatus(target.conversation, NEXT_CHECK_STATUS[checkStatusOf(target.conversation)]);
  return target;
}

/**
 * Moves the newest pull request whose row shows a check status between draft and ready for review. The app asks about no other
 * pull request's draft flag between updates. Like `checksTick`, it leaves the notification and the listing as they are.
 */
function draftTick(data: AccountData): MockThread {
  const target = newestWithCheckStatus(data);
  target.conversation.isDraft = !target.conversation.isDraft;
  return target;
}

/** The workflow of the runs the CI ticks add. It differs from the seeded one, so a row can name two failed workflows. */
const TICK_WORKFLOW = 'E2E';
/** How long before its notification a tick's run finishes, inside the window the app matches in. */
const RUN_LEAD_MS = 15_000;

/** The signed-in user's pull request on a CI branch. A generated inbox too small to hold it has none. */
function ciPullRequest(data: AccountData, branch: string) {
  const { login } = data.inbox.user;
  const found = pullRequestsOf(data.inbox).find(({ conversation }) => conversation.headRefName === branch && conversation.author.login === login);
  if (!found) {
    throw new TickError(`The inbox has no pull request on ${branch}`, 409);
  }
  return found;
}

/** Adds a run of the first CI pull request's newest commit and the CI notification it sends. */
function ciRunTick(data: AccountData, outcome: 'succeeded' | 'failed', updatedAt: string): MockThread {
  const { repository, conversation } = ciPullRequest(data, CI_PULL_REQUEST_BRANCH);
  addWorkflowRun(data.inbox, createRandom(data.version), {
    repository,
    workflow: TICK_WORKFLOW,
    branch: CI_PULL_REQUEST_BRANCH,
    event: 'pull_request',
    headSha: conversation.headRefOid,
    conclusion: outcome === 'failed' ? 'failure' : 'success',
    actor: data.inbox.user.login,
    finishedMs: Date.parse(updatedAt) - RUN_LEAD_MS,
  });
  // The app drops a failure that passing checks disagree with. Checks that already fail keep their mix.
  if (outcome === 'failed' && checkStatusOf(conversation) !== 'failing') {
    setCheckStatus(conversation, 'failing');
  }
  const thread = buildCiThread(nextThreadId(data), repository, { workflow: TICK_WORKFLOW, outcome, branch: CI_PULL_REQUEST_BRANCH }, updatedAt);
  data.inbox.threads.unshift(thread);
  return thread;
}

/** Merges a pull request as the signed-in user. Its notification stays as it is. */
function merge(data: AccountData, conversation: MockPullRequestConversation, mergedAt: string): void {
  if (conversation.merged) {
    throw new TickError(`The pull request on ${conversation.headRefName} is already merged`, 409);
  }
  const { login } = data.inbox.user;
  const id = `EV_tick_${data.version}_merge_${conversation.number}`;
  Object.assign(conversation, { state: 'MERGED', merged: true, isDraft: false, mergeConflicts: false, updatedAt: mergedAt });
  conversation.timeline.push({ type: 'event', id, event: 'merged', actor: login, createdAt: mergedAt }, { type: 'event', id: `${id}_closed`, event: 'closed', actor: login, stateReason: 'COMPLETED', createdAt: mergedAt });
}

/** Approves the held workflows of every pull request. Returns the thread of the one that has a notification. */
function workflowsApprovedTick(data: AccountData): MockThread {
  const waiting = pullRequestsOf(data.inbox).filter(({ conversation }) => conversation.state === 'OPEN' && conversation.workflowsWaitingSince !== undefined);
  if (waiting.length === 0) {
    throw new TickError('The inbox has no pull request whose workflows wait for approval', 409);
  }
  const { thread } = ciPullRequest(data, CI_PULL_REQUEST_BRANCH);
  for (const { conversation } of waiting) {
    delete conversation.workflowsWaitingSince;
  }
  return thread as MockThread;
}

/** The ticks that change a pull request and no notification, so the listing and its `ETag` stay as they are. Each returns the id of a thread about that pull request. */
const quietTicks = {
  checks: (data) => checksTick(data).notification.id,
  draft: (data) => draftTick(data).notification.id,
  'ci-passed': (data) => {
    const { conversation, thread } = ciPullRequest(data, CI_PULL_REQUEST_BRANCH);
    setCheckStatus(conversation, 'passing');
    return (thread as MockThread).notification.id;
  },
  'ci-merged': (data) => {
    const { repository, conversation } = ciPullRequest(data, CI_ONLY_BRANCH);
    merge(data, conversation, nextUpdateTime(data));
    // The pull request has no notification, so its CI notification stands for it.
    const ciThread = data.inbox.threads.find(({ notification }) => notification.repository.full_name === repository.full_name && notification.subject.title.endsWith(` for ${CI_ONLY_BRANCH} branch`));
    return (ciThread as MockThread).notification.id;
  },
  'own-merge': (data) => {
    const { conversation, thread } = ciPullRequest(data, CI_PULL_REQUEST_BRANCH);
    const mergedAt = nextUpdateTime(data);
    merge(data, conversation, mergedAt);
    conversation.headRef = null;
    conversation.timeline.push({ type: 'head-ref-deleted', id: `HD_tick_${data.version}_${conversation.number}`, actor: data.inbox.user.login, refName: conversation.headRefName, createdAt: mergedAt });
    return (thread as MockThread).notification.id;
  },
  'workflows-approved': (data) => workflowsApprovedTick(data).notification.id,
} satisfies Partial<Record<TickKind, (data: AccountData) => string>>;

function isQuietTick(kind: TickKind): kind is keyof typeof quietTicks {
  return kind in quietTicks;
}

export function applyTick(state: MockState, account: AccountName, kind: TickKind): { threadId: string } {
  const data = state.accounts[account];
  if (isQuietTick(kind)) {
    return { threadId: quietTicks[kind](data) };
  }
  const updatedAt = nextUpdateTime(data);
  let thread: MockThread;
  switch (kind) {
    case 'new':
      thread = addIssueThread(data, 'subscribed', null, updatedAt);
      break;
    case 'new-pr':
      thread = addPullRequestThread(data, updatedAt);
      break;
    case 'mention':
      thread = mentionTick(data, 'mention', updatedAt);
      break;
    case 'team-mention':
      thread = mentionTick(data, 'team_mention', updatedAt);
      break;
    case 'comment-without-mention':
      thread = commentWithoutMentionTick(data, updatedAt);
      break;
    case 'comment':
      thread = commentOnNewestTick(data, updatedAt);
      break;
    case 'approval':
      thread = addApprovalThread(data, updatedAt);
      break;
    case 'close-issue':
      thread = closeIssueTick(data, updatedAt);
      break;
    case 'label':
      thread = labelTick(data, updatedAt);
      break;
    case 'push':
      thread = pushTick(data, updatedAt, false);
      break;
    case 'own-push':
      thread = pushTick(data, updatedAt, true);
      break;
    case 'team-review-request':
      thread = teamReviewRequestTick(data, updatedAt);
      break;
    case 'ci-failed':
      thread = ciRunTick(data, 'failed', updatedAt);
      break;
    case 'ci-succeeded':
      thread = ciRunTick(data, 'succeeded', updatedAt);
      break;
  }
  state.touch(account);
  return { threadId: thread.notification.id };
}

async function readJsonObject(request: Request): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => null);
  return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
}

export interface ControlHooks {
  /** Closes or reopens the API listener. Resolves once the listener is in the requested state. */
  setOffline(on: boolean): Promise<void>;
}

export function createControlHandlers(state: MockState, hooks: ControlHooks): RequestHandler[] {
  return [
    http.post('/__mock/offline', async ({ request }) => {
      const { on } = await readJsonObject(request);
      if (typeof on !== 'boolean') {
        return HttpResponse.json({ message: 'Body must be {"on": boolean}' }, { status: 400 });
      }
      try {
        await hooks.setOffline(on);
      } catch (error) {
        return HttpResponse.json({ message: error instanceof Error ? error.message : "Couldn't change the listener." }, { status: 500 });
      }
      return HttpResponse.json({ offline: state.offline });
    }),

    http.post('/__mock/scenario', async ({ request }) => {
      const { name } = await readJsonObject(request);
      if (!isScenario(name)) {
        return HttpResponse.json({ message: 'Unknown scenario' }, { status: 400 });
      }
      state.scenario = name;
      state.touchAll();
      return HttpResponse.json({ scenario: name });
    }),

    http.post('/__mock/github-status', async ({ request }) => {
      const { state: name } = await readJsonObject(request);
      if (!isGithubStatusState(name)) {
        return HttpResponse.json({ message: `Unknown state. Use one of: ${githubStatusStates.join(', ')}` }, { status: 400 });
      }
      state.githubStatus = name;
      return HttpResponse.json({ state: name });
    }),

    http.post('/__mock/device-flow', async ({ request }) => {
      const { outcome, account } = await readJsonObject(request);
      if (!isDeviceOutcome(outcome)) {
        return HttpResponse.json({ message: `Unknown outcome. Use one of: ${deviceOutcomes.join(', ')}` }, { status: 400 });
      }
      const signsIn = accountDeviceOutcomes.includes(outcome);
      if (signsIn && !isAccountName(account)) {
        return HttpResponse.json({ message: `The ${outcome} outcome signs an account in. Name one of: ${accountNames.join(', ')}` }, { status: 400 });
      }
      if (!signsIn && account !== undefined) {
        return HttpResponse.json({ message: `The ${outcome} outcome signs no account in, so it takes no account` }, { status: 400 });
      }
      state.deviceOutcome = outcome;
      state.deviceAccount = signsIn ? (account as AccountName) : null;
      return HttpResponse.json({ outcome, account: state.deviceAccount });
    }),

    http.post('/__mock/oauth-lifetime', async ({ request }) => {
      const { seconds } = await readJsonObject(request);
      if (typeof seconds !== 'number' || !Number.isInteger(seconds) || seconds < 1) {
        return HttpResponse.json({ message: 'Body must be {"seconds": a whole number of at least 1}' }, { status: 400 });
      }
      state.oauth.accessTokenLifetime = seconds;
      return HttpResponse.json({ accessTokenLifetime: seconds });
    }),

    http.post('/__mock/oauth-expire', () => HttpResponse.json({ expired: expireAccessTokens(state) })),

    http.post('/__mock/tick', async ({ request }) => {
      const { kind, account } = await readJsonObject(request);
      if (!isTickKind(kind)) {
        return HttpResponse.json({ message: `Unknown tick kind. Use one of: ${tickKinds.join(', ')}` }, { status: 400 });
      }
      if (account !== undefined && !isAccountName(account)) {
        return HttpResponse.json({ message: `Unknown account. Use one of: ${accountNames.join(', ')}` }, { status: 400 });
      }
      try {
        const targets = account === undefined ? defaultTickAccounts : [account];
        const threads = Object.fromEntries(targets.map((name) => [name, applyTick(state, name, kind).threadId]));
        return HttpResponse.json({ kind, threads });
      } catch (error) {
        if (error instanceof TickError) {
          return HttpResponse.json({ message: error.message }, { status: error.status });
        }
        throw error;
      }
    }),

    http.post('/__mock/reset', () => {
      state.reset();
      return HttpResponse.json({ ok: true });
    }),
  ];
}
