import { HttpResponse } from 'msw';
import { graphql, type GraphQLHandler, type GraphQLVariables } from 'msw/graphql';
import type { MockBranchChange, MockConversation, MockDiscussionConversation, MockFailureKind, MockFailureOperation, MockInbox, MockIssueConversation, MockPullRequestConversation, MockThread } from '../data/generate-inbox';
import { pullRequestsOf } from '../data/generate-inbox';
import type { AccountName } from '../accounts';
import { type MockState, nextUpdateTime } from '../mock-state';
import { authenticate, tokenScopes } from './accepted-token';
import {
  type ActivityRef,
  checkStatusShape,
  commitPullRequestShape,
  commitShape,
  discussionActivityShape,
  discussionEarlierShape,
  discussionSearchNode,
  discussionShape,
  discussionStateShape,
  issueActivityShape,
  issueDetailsShape,
  issueEarlierShape,
  issueShape,
  issueBranchShape,
  issueStateShape,
  pullRequestChecksShape,
  pullRequestDetailsShape,
  pullRequestHeadShape,
  pullRequestReviewThreadsShape,
  pullRequestShape,
  nodeId,
  revisionsShape,
  workflowWaitShape,
} from './graphql-shapes';

export const SLOW_DELAY_MS = 3000;
const INITIAL_RATE_LIMIT = 5000;
const SEARCH_LIMIT = 5;
const WAIT_PAGE_SIZE = 50;

const PROJECT_ITEMS = 'projectItems(first: 20) {';
/** The parts of a query that only a token with `read:project` may send: the project events of a conversation, and the project items of its details. */
const PROJECT_FIELDS = ['... on AddedToProjectV2Event', PROJECT_ITEMS];

export interface GraphqlHandlerOptions {
  sleep?: (ms: number) => Promise<void>;
}

interface GraphqlError {
  type: string;
  /** List indices are numbers. */
  path: (string | number)[];
  message: string;
}

type Outcome = { value: unknown } | { error: GraphqlError };

interface Operation {
  name: string;
  kind: 'query' | 'mutation';
  /** Path of the response field that holds the operation result. */
  path: string[];
  /** Full name of the repository the operation touches, or null when it cannot be told. */
  repoOf(inbox: MockInbox, variables: GraphQLVariables): string | null;
  /** `changed` records a change to the inbox, which a mutation calls. */
  resolve(inbox: MockInbox, variables: GraphQLVariables, changed: () => void, query: string): Outcome;
  /** Set on an operation that a thread's `failure` can name: which operation it is, and the thread a request is about. */
  failable?: { operation: MockFailureOperation; threadOf(inbox: MockInbox, variables: GraphQLVariables): MockThread | null };
}

const RESTRICTION_MESSAGE = (org: string) => `Although you appear to have the correct authorization credentials, the \`${org}\` organization has enabled OAuth App access restrictions, meaning that data access to third-parties is limited.`;

/** The response GitHub gives for each failure kind, under the operation's `path`. */
function failureResponse(kind: MockFailureKind, path: string[], repo: string, extra: Record<string, unknown>): Response {
  const failed = (error: { type?: string; path: string[]; message: string }) => HttpResponse.json({ data: { ...wrap(path, null), ...extra }, errors: [error] });
  switch (kind) {
    case 'serverError':
      return Response.json({ message: 'Server Error' }, { status: 500 });
    case 'rateLimited':
      return HttpResponse.json({ data: null, errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] });
    case 'forbidden':
      return failed({ type: 'FORBIDDEN', path, message: 'Resource not accessible by personal access token' });
    case 'notFound':
      return failed({ type: 'NOT_FOUND', path, message: `Could not resolve to a node at ${path.join('.')}.` });
    case 'restricted':
      return failed({ type: 'FORBIDDEN', path, message: RESTRICTION_MESSAGE(repo.split('/')[0]) });
    case 'httpError':
      return Response.json({ message: 'Validation Failed' }, { status: 422 });
    case 'branchProtected':
      // GitHub's own wording for this refusal is not on record; the app shows whatever message it gets.
      return failed({ path, message: 'Cannot delete this branch: it is protected by a branch protection rule.' });
  }
}

/**
 * A dev build of the app runs React in StrictMode, which sends the pane's first conversation request twice at once. Answers this
 * soon after a case's first answer count as that first answer, so both copies show the pull request before its branch changes.
 */
export const FIRST_ANSWER_GRACE_MS = 2000;

/** The answer to `DeleteRef` on a branch change case. The app's re-check should refuse before it gets here, and the branch stays either way. */
const KEPT_BRANCH_MESSAGE = 'The mock keeps this branch: the app should have refused to delete it after its re-check.';

/** A different tip than the merge's head commit. */
const NEW_COMMIT_OID = 'f'.repeat(40);

/** Where the unreadable cross-reference sits in the first timeline page of `unreadableReference` pull requests. */
const UNREADABLE_REFERENCE_INDEX = 1;

/** The answer for a pull request with an unreadable cross-reference: its timeline gets a null node at that place, and an error scoped to the node's `source` comes with the data. */
function withUnreadableReference(path: string[], pullRequest: ReturnType<typeof pullRequestShape>): { value: unknown; error: GraphqlError } {
  const nodes: unknown[] = [...pullRequest.timelineItems.nodes];
  nodes.splice(UNREADABLE_REFERENCE_INDEX, 0, null);
  const error = { type: 'FORBIDDEN', path: [...path, 'timelineItems', 'nodes', UNREADABLE_REFERENCE_INDEX, 'source'], message: 'Resource protected by organization SAML enforcement. You must grant your OAuth token access to this organization.' };
  return { value: { ...pullRequest, timelineItems: { ...pullRequest.timelineItems, nodes } }, error };
}

/** Changes a pull request the way GitHub would after a push to its branch, or after the branch became the default. */
function changeBranch(pullRequest: MockPullRequestConversation, change: MockBranchChange): void {
  const { headRef } = pullRequest;
  if (!headRef) {
    throw new Error(`A branch change case has no head branch: #${pullRequest.number}`);
  }
  switch (change) {
    case 'newCommits':
      headRef.target = { oid: NEW_COMMIT_OID };
      break;
    case 'defaultBranch':
      pullRequest.headRepository = { ...pullRequest.headRepository, defaultBranchRef: { name: headRef.name } };
      break;
  }
}

/** The first private repository of the inbox, which the forbidden-repo scenario locks. */
export function findForbiddenRepo(inbox: MockInbox): string | null {
  return inbox.repos.find((repo) => repo.private)?.full_name ?? null;
}

function repoName(variables: GraphQLVariables): string {
  return `${String(variables.owner)}/${String(variables.name)}`;
}

function threadsOf(inbox: MockInbox, repo: string): MockThread[] {
  return inbox.threads.filter((thread) => thread.notification.repository.full_name === repo);
}

function findThread(inbox: MockInbox, variables: GraphQLVariables, kind: MockConversation['kind']): MockThread | null {
  return (
    threadsOf(inbox, repoName(variables)).find((thread) => {
      const conversation = thread.conversation;
      return conversation.kind === kind && 'number' in conversation && conversation.number === variables.number;
    }) ?? null
  );
}

function findCommitThread(inbox: MockInbox, variables: GraphQLVariables): MockThread | null {
  return threadsOf(inbox, repoName(variables)).find((thread) => thread.conversation.kind === 'commit' && thread.conversation.oid === variables.oid) ?? null;
}

function findPullRequest(inbox: MockInbox, variables: GraphQLVariables): MockPullRequestConversation | null {
  const repo = repoName(variables);
  return pullRequestsOf(inbox).find(({ repository, conversation }) => repository.full_name === repo && conversation.number === variables.number)?.conversation ?? null;
}

function findConversation<K extends MockConversation['kind']>(inbox: MockInbox, variables: GraphQLVariables, kind: K): Extract<MockConversation, { kind: K }> | null {
  if (kind === 'pullRequest') {
    return findPullRequest(inbox, variables) as Extract<MockConversation, { kind: K }> | null;
  }
  return (findThread(inbox, variables, kind)?.conversation as Extract<MockConversation, { kind: K }> | undefined) ?? null;
}

function pullRequestUpdatedAt(inbox: MockInbox, variables: GraphQLVariables): string | undefined {
  return findPullRequest(inbox, variables)?.updatedAt ?? findThread(inbox, variables, 'pullRequest')?.notification.updated_at;
}

/** The `CommitPullRequestFields` of each pull request of a repository whose head branch is `branch`, whatever its state. */
function pullRequestNodesOfBranch(inbox: MockInbox, repo: string, branch: string) {
  return pullRequestsOf(inbox)
    .filter(({ repository, conversation }) => repository.full_name === repo && conversation.headRefName === branch)
    .map(({ conversation }) => commitPullRequestShape(conversation, inbox.user.login));
}

function notFound(path: string[], message: string): Outcome {
  return { error: { type: 'NOT_FOUND', path, message } };
}

function repoMissing(inbox: MockInbox, variables: GraphQLVariables): Outcome | null {
  const name = repoName(variables);
  if (inbox.repos.some((repo) => repo.full_name === name)) {
    return null;
  }
  return notFound(['repository'], `Could not resolve to a Repository with the name '${name}'.`);
}

function lookup<K extends MockConversation['kind']>(inbox: MockInbox, variables: GraphQLVariables, kind: K, field: string, label: string, shape: (conversation: Extract<MockConversation, { kind: K }>) => unknown): Outcome {
  const missing = repoMissing(inbox, variables);
  if (missing) {
    return missing;
  }
  const conversation = findConversation(inbox, variables, kind);
  if (!conversation) {
    return notFound(['repository', field], `Could not resolve to ${label} with the number of ${String(variables.number)}.`);
  }
  return { value: shape(conversation) };
}

/** The issue description or comment with the node id. Only the edited comments case has past versions, and it is an issue. */
function editedTextOf(inbox: MockInbox, id: unknown) {
  for (const { conversation } of inbox.threads) {
    if (conversation.kind === 'issue') {
      if (nodeId(conversation) === id) {
        return conversation;
      }
      for (const item of conversation.timeline) {
        if (item.type === 'comment' && item.id === id) {
          return item;
        }
      }
    }
  }
  return null;
}

function parseSearchQuery(query: unknown): { repo: string; title: string } | null {
  const match = /^repo:(\S+)\s+in:title\s+"(.*)"$/.exec(typeof query === 'string' ? query.trim() : '');
  if (!match) {
    return null;
  }
  return { repo: match[1], title: match[2].replaceAll('\\"', '"') };
}

function findPullRequestByRef(inbox: MockInbox, refId: unknown) {
  return pullRequestsOf(inbox).find(({ conversation }) => conversation.headRef?.id === refId) ?? null;
}

const repositoryOperations: Operation[] = [
  {
    name: 'IssueConversation',
    kind: 'query',
    path: ['repository', 'issue'],
    repoOf: (_inbox, variables) => repoName(variables),
    resolve: (inbox, variables, _changed, query) =>
      lookup(inbox, variables, 'issue', 'issue', 'an Issue', (issue) => issueShape(issue, variables.after as string | null | undefined, query.includes('... on AddedToProjectV2Event'), query.includes('projectEvents: timelineItems'))),
    failable: { operation: 'conversation', threadOf: (inbox, variables) => findThread(inbox, variables, 'issue') },
  },
  {
    name: 'PullRequestConversation',
    kind: 'query',
    path: ['repository', 'pullRequest'],
    repoOf: (_inbox, variables) => repoName(variables),
    resolve: (inbox, variables, _changed, query) =>
      lookup(inbox, variables, 'pullRequest', 'pullRequest', 'a PullRequest', (pullRequest) => ({
        ...pullRequestShape(pullRequest, variables.after as string | null | undefined, query.includes('... on AddedToProjectV2Event'), query.includes('projectEvents: timelineItems')),
        updatedAt: pullRequestUpdatedAt(inbox, variables),
      })),
    failable: { operation: 'conversation', threadOf: (inbox, variables) => findThread(inbox, variables, 'pullRequest') },
  },
  {
    name: 'PullRequestReviewThreads',
    kind: 'query',
    path: ['repository', 'pullRequest'],
    repoOf: (_inbox, variables) => repoName(variables),
    resolve: (inbox, variables) => lookup(inbox, variables, 'pullRequest', 'pullRequest', 'a PullRequest', (pullRequest) => pullRequestReviewThreadsShape(pullRequest, variables.after as string | null | undefined)),
  },
  {
    name: 'PullRequestHead',
    kind: 'query',
    path: ['repository', 'pullRequest'],
    repoOf: (_inbox, variables) => repoName(variables),
    resolve: (inbox, variables) => lookup(inbox, variables, 'pullRequest', 'pullRequest', 'a PullRequest', pullRequestHeadShape),
    failable: { operation: 'conversation', threadOf: (inbox, variables) => findThread(inbox, variables, 'pullRequest') },
  },
  {
    name: 'PullRequestChecks',
    kind: 'query',
    path: ['repository', 'pullRequest'],
    repoOf: (_inbox, variables) => repoName(variables),
    resolve: (inbox, variables) => lookup(inbox, variables, 'pullRequest', 'pullRequest', 'a PullRequest', (pullRequest) => ({ ...pullRequestChecksShape(pullRequest), updatedAt: pullRequestUpdatedAt(inbox, variables) })),
    failable: { operation: 'checks', threadOf: (inbox, variables) => findThread(inbox, variables, 'pullRequest') },
  },
  {
    name: 'CommentRevisions',
    kind: 'query',
    path: ['node'],
    repoOf: () => null,
    resolve: (inbox, { id }) => {
      const edited = editedTextOf(inbox, id);
      return edited === null ? notFound(['node'], `Could not resolve to a node with the global id of '${String(id)}'.`) : { value: revisionsShape(edited) };
    },
  },
  {
    name: 'IssueDetails',
    kind: 'query',
    path: ['repository', 'issue'],
    repoOf: (_inbox, variables) => repoName(variables),
    resolve: (inbox, variables, _changed, query) => lookup(inbox, variables, 'issue', 'issue', 'an Issue', (issue) => issueDetailsShape(issue, query.includes(PROJECT_ITEMS))),
    failable: { operation: 'details', threadOf: (inbox, variables) => findThread(inbox, variables, 'issue') },
  },
  {
    name: 'PullRequestDetails',
    kind: 'query',
    path: ['repository', 'pullRequest'],
    repoOf: (_inbox, variables) => repoName(variables),
    resolve: (inbox, variables, _changed, query) => lookup(inbox, variables, 'pullRequest', 'pullRequest', 'a PullRequest', (pullRequest) => pullRequestDetailsShape(pullRequest, query.includes(PROJECT_ITEMS))),
    failable: { operation: 'details', threadOf: (inbox, variables) => findThread(inbox, variables, 'pullRequest') },
  },
  {
    name: 'DiscussionConversation',
    kind: 'query',
    path: ['repository', 'discussion'],
    repoOf: (_inbox, variables) => repoName(variables),
    resolve: (inbox, variables) => lookup(inbox, variables, 'discussion', 'discussion', 'a Discussion', (discussion) => discussionShape(discussion, variables.after as string | null | undefined)),
    failable: { operation: 'conversation', threadOf: (inbox, variables) => findThread(inbox, variables, 'discussion') },
  },
  {
    name: 'CommitConversation',
    kind: 'query',
    path: ['repository', 'object'],
    repoOf: (_inbox, variables) => repoName(variables),
    resolve: (inbox, variables) => {
      const missing = repoMissing(inbox, variables);
      if (missing) {
        return missing;
      }
      const commit = findCommitThread(inbox, variables)?.conversation;
      if (commit?.kind !== 'commit') {
        return notFound(['repository', 'object'], `Could not resolve to an object with the oid of ${String(variables.oid)}.`);
      }
      return { value: commitShape(commit) };
    },
    failable: { operation: 'conversation', threadOf: findCommitThread },
  },
  {
    name: 'CommitPullRequests',
    kind: 'query',
    path: ['repository'],
    repoOf: (_inbox, variables) => repoName(variables),
    resolve: (inbox, variables) => {
      const missing = repoMissing(inbox, variables);
      if (missing) {
        return missing;
      }
      const repo = repoName(variables);
      // The run's branch finds the pull request of a commit that a later push left behind.
      const branch = inbox.workflowRuns.find((run) => run.repository.full_name === repo && run.head_sha === variables.oid && run.event === 'pull_request')?.head_branch;
      return { value: { object: { associatedPullRequests: { nodes: branch ? pullRequestNodesOfBranch(inbox, repo, branch) : [] } } } };
    },
  },
];

const findDiscussion: Operation = {
  name: 'FindDiscussion',
  kind: 'query',
  path: ['search'],
  repoOf: (_inbox, variables) => parseSearchQuery(variables.query)?.repo ?? null,
  resolve: (inbox, variables) => {
    const search = parseSearchQuery(variables.query);
    const needle = search?.title.toLowerCase() ?? '';
    const nodes = search
      ? threadsOf(inbox, search.repo)
          .flatMap((thread) => (thread.conversation.kind === 'discussion' ? [thread.conversation] : []))
          .filter((discussion) => discussion.title.toLowerCase().includes(needle))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .slice(0, SEARCH_LIMIT)
          .map(discussionSearchNode)
      : [];
    return { value: { nodes } };
  },
};

const deleteRef: Operation = {
  name: 'DeleteRef',
  kind: 'mutation',
  path: ['deleteRef'],
  repoOf: (inbox, variables) => findPullRequestByRef(inbox, variables.refId)?.repository.full_name ?? null,
  resolve: (inbox, variables, changed) => {
    const found = findPullRequestByRef(inbox, variables.refId);
    if (!found) {
      return notFound(['deleteRef'], `Could not resolve to a node with the global id of '${String(variables.refId)}'.`);
    }
    found.conversation.headRef = null;
    changed();
    return { value: { clientMutationId: null } };
  },
  failable: { operation: 'deleteRef', threadOf: (inbox, variables) => findPullRequestByRef(inbox, variables.refId)?.thread ?? null },
};

function wrap(path: (string | number)[], value: unknown): Record<string, unknown> {
  return path.reduceRight<unknown>((inner, key) => ({ [key]: inner }), value) as Record<string, unknown>;
}

type ActivityField = 'issueOrPullRequest' | 'discussion';

interface ActivityAlias {
  alias: string;
  field: ActivityField;
  variables: GraphQLVariables;
}

const ACTIVITY_ALIAS = /\b(t(\d+))\s*:\s*repository\s*\(\s*owner\s*:\s*\$o\2\s*,\s*name\s*:\s*\$n\2\s*\)\s*\{\s*(issueOrPullRequest|discussion)\s*\(\s*number\s*:\s*\$k\2\s*\)/g;

/** The aliases of an `ActivityBatch`, `ActivityPages`, `StateBatch`, `BranchBatch`, or `CheckStatusBatch` query, each with the owner, name, number, and `ActivityPages` cursor of its variables. */
function activityAliases(query: string, variables: GraphQLVariables): ActivityAlias[] {
  return [...query.matchAll(ACTIVITY_ALIAS)].map(([, alias, index, field]) => ({
    alias,
    field: field as ActivityField,
    variables: { owner: variables[`o${index}`], name: variables[`n${index}`], number: variables[`k${index}`], before: variables[`c${index}`] },
  }));
}

/** What a batch answers per alias: the activity shapes, the earlier pages of a timeline, or the state shapes without a timeline. */
interface BatchShapes {
  issue: (conversation: MockIssueConversation | MockPullRequestConversation, login: string, ref: ActivityRef, before?: string) => object;
  discussion: (discussion: MockDiscussionConversation, login: string, ref: ActivityRef, before?: string) => object;
}

const ACTIVITY_SHAPES: BatchShapes = { issue: issueActivityShape, discussion: discussionActivityShape };
const EARLIER_SHAPES: BatchShapes = { issue: issueEarlierShape, discussion: discussionEarlierShape };
const STATE_SHAPES: BatchShapes = { issue: issueStateShape, discussion: discussionStateShape };
const BRANCH_SHAPES: BatchShapes = {
  issue: issueBranchShape,
  discussion: () => {
    throw new Error('BranchBatch never asks for a discussion');
  },
};

const CHECK_STATUS_SHAPES: BatchShapes = {
  issue: (conversation) => {
    if (conversation.kind !== 'pullRequest') {
      throw new Error('CheckStatusBatch never asks for an issue');
    }
    return checkStatusShape(conversation);
  },
  discussion: () => {
    throw new Error('CheckStatusBatch never asks for a discussion');
  },
};

function resolveActivity(inbox: MockInbox, { field, variables }: ActivityAlias, shapes: BatchShapes): Outcome {
  const ref: ActivityRef = { owner: String(variables.owner), name: String(variables.name), number: Number(variables.number) };
  const before = typeof variables.before === 'string' ? variables.before : undefined;
  if (field === 'discussion') {
    return lookup(inbox, variables, 'discussion', 'discussion', 'a Discussion', (discussion) => shapes.discussion(discussion, inbox.user.login, ref, before));
  }
  const missing = repoMissing(inbox, variables);
  if (missing) {
    return missing;
  }
  const conversation = findConversation(inbox, variables, 'issue') ?? findConversation(inbox, variables, 'pullRequest');
  if (!conversation) {
    return notFound(['repository', 'issueOrPullRequest'], `Could not resolve to an issue or pull request with the number of ${String(variables.number)}.`);
  }
  return { value: shapes.issue(conversation, inbox.user.login, ref, before) };
}

/** Answers every alias of an `ActivityBatch`, `ActivityPages`, `StateBatch`, `BranchBatch`, or `CheckStatusBatch` query. A failed alias is null or holds a null field, with its error under the alias path. */
function batchAnswer(state: MockState, inbox: MockInbox, query: string, variables: GraphQLVariables, shapes: BatchShapes): { data: Record<string, unknown>; errors: GraphqlError[] } {
  const forbiddenRepo = state.scenario === 'forbidden-repo' ? findForbiddenRepo(inbox) : null;
  const data: Record<string, unknown> = {};
  const errors: GraphqlError[] = [];
  for (const entry of activityAliases(query, variables)) {
    const { alias, field } = entry;
    const outcome: Outcome =
      forbiddenRepo !== null && repoName(entry.variables) === forbiddenRepo
        ? { error: { type: 'FORBIDDEN', path: ['repository', field], message: `Resource not accessible by personal access token for ${forbiddenRepo}` } }
        : resolveActivity(inbox, entry, shapes);
    if ('error' in outcome) {
      const inner = outcome.error.path.slice(1);
      errors.push({ ...outcome.error, path: [alias, ...inner] });
      data[alias] = inner.length === 0 ? null : wrap(inner, null);
    } else {
      data[alias] = { [field]: outcome.value };
    }
  }
  return { data, errors };
}

const BRANCH_ALIAS = /\b(t(\d+))\s*:\s*repository\s*\(\s*owner\s*:\s*\$o\2\s*,\s*name\s*:\s*\$n\2\s*\)\s*\{\s*pullRequests\s*\(\s*headRefName\s*:\s*\$b\2\b/g;

/** Answers every alias of a `BranchPullRequestsBatch` query. An alias whose repository can't be read is null, with its error under the alias. */
function branchPullRequestsAnswer(state: MockState, inbox: MockInbox, query: string, variables: GraphQLVariables): { data: Record<string, unknown>; errors: GraphqlError[] } {
  const forbiddenRepo = state.scenario === 'forbidden-repo' ? findForbiddenRepo(inbox) : null;
  const data: Record<string, unknown> = {};
  const errors: GraphqlError[] = [];
  for (const [, alias, index] of query.matchAll(BRANCH_ALIAS)) {
    const repository = { owner: variables[`o${index}`], name: variables[`n${index}`] };
    const repo = repoName(repository);
    const missing = repoMissing(inbox, repository);
    if (repo === forbiddenRepo) {
      data[alias] = null;
      errors.push({ type: 'FORBIDDEN', path: [alias], message: `Resource not accessible by personal access token for ${repo}` });
    } else if (missing && 'error' in missing) {
      data[alias] = null;
      errors.push({ ...missing.error, path: [alias] });
    } else {
      data[alias] = { pullRequests: { nodes: pullRequestNodesOfBranch(inbox, repo, String(variables[`b${index}`])) } };
    }
  }
  return { data, errors };
}

/** Answers `WorkflowWaits`: the signed-in user's open pull requests, most recently updated first. */
function workflowWaitNodes(inbox: MockInbox) {
  const { login } = inbox.user;
  return pullRequestsOf(inbox)
    .filter(({ conversation }) => conversation.state === 'OPEN' && conversation.author.login === login)
    .map((entry) => ({ ...entry, updatedAt: entry.conversation.updatedAt ?? entry.thread?.notification.updated_at ?? entry.conversation.createdAt }))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, WAIT_PAGE_SIZE)
    .map(({ repository, conversation }) => workflowWaitShape(repository, conversation, login));
}

function bearerToken(request: Request): string | null {
  const header = request.headers.get('authorization');
  if (!header) {
    return null;
  }
  return header.replace(/^(token|bearer)\s+/i, '').trim() || null;
}

/** GitHub fails a whole query that has project fields when the token lacks `read:project`: `data` is null and the error has no `path`. */
function insufficientScopes(query: string, field: string, tokenScopeList: string[]): Response {
  const offset = query.indexOf(field);
  const before = query.slice(0, offset).split('\n');
  const message = `Your token has not been granted the required scopes to execute this query. The 'id' field requires one of the following scopes: ['read:project'], but your token has only been granted the: [${tokenScopeList.map((scope) => `'${scope}'`).join(', ')}] scopes. Please modify your token's OAuth Scopes at https://github.com/settings/tokens.`;
  const errors = [{ type: 'INSUFFICIENT_SCOPES', locations: [{ line: before.length, column: before[before.length - 1].length + 1 }], message }];
  return HttpResponse.json({ data: null, errors });
}

function badCredentials(): Response {
  return Response.json({ message: 'Bad credentials' }, { status: 401 });
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function createGraphqlHandlers(state: MockState, { sleep = defaultSleep }: GraphqlHandlerOptions = {}): GraphQLHandler[] {
  // GraphQL handlers in msw 3 ignore the resolution baseUrl, so a bare '/graphql' never matches in Node.
  const api = graphql.link('*/graphql');
  let remaining = INITIAL_RATE_LIMIT;

  /** Registers an operation behind the shared auth, scenario, and `rateLimit` handling. */
  function register(name: string, kind: Operation['kind'], respond: (account: AccountName, query: string, variables: GraphQLVariables, extra: Record<string, unknown>) => Response) {
    const registerOn = kind === 'query' ? api.query : api.mutation;
    return registerOn(name, async ({ request, query, variables }) => {
      const token = bearerToken(request);
      const account = token === null ? null : authenticate(state, token);
      if (account === null || state.scenario === 'auth-revoked') {
        return badCredentials();
      }
      if (state.scenario === 'server-error') {
        return Response.json({ message: 'Server Error' }, { status: 500 });
      }
      if (state.scenario === 'slow') {
        await sleep(SLOW_DELAY_MS);
      }

      const wantsRateLimit = /\brateLimit\b/.test(query);
      const rateLimited = state.scenario === 'rate-limited';
      remaining = rateLimited ? 0 : Math.max(0, remaining - 1);
      const extra = wantsRateLimit ? { rateLimit: { cost: 1, remaining } } : {};

      if (rateLimited) {
        const errors = [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }];
        return HttpResponse.json({ data: wantsRateLimit ? extra : null, errors });
      }
      const scopes = tokenScopes(state, token as string);
      const projectField = PROJECT_FIELDS.find((field) => query.includes(field));
      if (scopes !== null && projectField !== undefined && !scopes.includes('read:project')) {
        return insufficientScopes(query, projectField, scopes);
      }
      return respond(account, query, variables, extra);
    });
  }

  /**
   * How a mock case answers a request for its own operation: with a failure response, or null to answer normally. A refresh
   * case answers its first request normally and moves its `updated_at` forward; once a notifications listing has shown that,
   * it fails. A branch change case changes its pull request once its first answer is past the grace period.
   */
  function mockCaseAnswer(account: AccountName, operation: Operation & { failable: NonNullable<Operation['failable']> }, thread: MockThread, repo: string, extra: Record<string, unknown>): Response | null {
    const data = state.accounts[account];
    const id = thread.notification.id;
    const first = data.firstAnswers.get(id);
    const { failure, branchChange } = thread;
    const kind = operation.failable.operation;

    if (branchChange !== undefined && kind === 'deleteRef') {
      return HttpResponse.json({ data: { ...wrap(operation.path, null), ...extra }, errors: [{ path: operation.path, message: KEPT_BRANCH_MESSAGE }] });
    }
    if (branchChange !== undefined && kind === 'conversation' && thread.conversation.kind === 'pullRequest') {
      if (!first) {
        data.firstAnswers.set(id, { at: state.now().getTime(), listed: false });
      } else if (state.now().getTime() - first.at >= FIRST_ANSWER_GRACE_MS) {
        changeBranch(thread.conversation, branchChange);
      }
      return null;
    }
    if (failure === undefined || failure.operation !== kind) {
      return null;
    }
    if (failure.timing === 'afterRefresh' && !first?.listed) {
      if (!first) {
        data.firstAnswers.set(id, { at: state.now().getTime(), listed: false });
        thread.notification = { ...thread.notification, updated_at: nextUpdateTime(data) };
        state.touch(account);
      }
      return null;
    }
    return failureResponse(failure.kind, operation.path, repo, extra);
  }

  function handle(operation: Operation) {
    return register(operation.name, operation.kind, (account, query, variables, extra) => {
      const { inbox } = state.accounts[account];
      const repo = operation.repoOf(inbox, variables);
      const forbidden = state.scenario === 'forbidden-repo' && repo !== null && repo === findForbiddenRepo(inbox);
      const { failable } = operation;
      const thread = forbidden || !failable ? null : failable.threadOf(inbox, variables);
      const failed = thread !== null && failable && repo !== null ? mockCaseAnswer(account, { ...operation, failable }, thread, repo, extra) : null;
      if (failed) {
        return failed;
      }
      const outcome: Outcome = forbidden ? { error: { type: 'FORBIDDEN', path: operation.path, message: `Resource not accessible by personal access token for ${repo}` } } : operation.resolve(inbox, variables, () => state.touch(account), query);

      if ('error' in outcome) {
        const { error } = outcome;
        return HttpResponse.json({ data: { ...wrap(error.path, null), ...extra }, errors: [error] });
      }
      if (thread?.unreadableReference && operation.name === 'PullRequestConversation') {
        const hidden = withUnreadableReference(operation.path, outcome.value as ReturnType<typeof pullRequestShape>);
        return HttpResponse.json({ data: { ...wrap(operation.path, hidden.value), ...extra }, errors: [hidden.error] });
      }
      return HttpResponse.json({ data: { ...wrap(operation.path, outcome.value), ...extra } });
    });
  }

  function registerBatch(name: string, answer: (inbox: MockInbox, query: string, variables: GraphQLVariables) => { data: Record<string, unknown>; errors: GraphqlError[] }) {
    return register(name, 'query', (account, query, variables, extra) => {
      const { data, errors } = answer(state.accounts[account].inbox, query, variables);
      return HttpResponse.json(errors.length > 0 ? { data: { ...data, ...extra }, errors } : { data: { ...data, ...extra } });
    });
  }

  function registerActivityBatch(name: string, shapes: BatchShapes) {
    return registerBatch(name, (inbox, query, variables) => batchAnswer(state, inbox, query, variables, shapes));
  }

  const batches = [
    registerActivityBatch('ActivityBatch', ACTIVITY_SHAPES),
    registerActivityBatch('ActivityPages', EARLIER_SHAPES),
    registerActivityBatch('StateBatch', STATE_SHAPES),
    registerActivityBatch('BranchBatch', BRANCH_SHAPES),
    registerActivityBatch('CheckStatusBatch', CHECK_STATUS_SHAPES),
    registerBatch('BranchPullRequestsBatch', (inbox, query, variables) => branchPullRequestsAnswer(state, inbox, query, variables)),
  ];

  const workflowWaits = register('WorkflowWaits', 'query', (account, _query, _variables, extra) => HttpResponse.json({ data: { viewer: { pullRequests: { nodes: workflowWaitNodes(state.accounts[account].inbox) } }, ...extra } }));

  return [...[...repositoryOperations, findDiscussion, deleteRef].map(handle), ...batches, workflowWaits];
}
