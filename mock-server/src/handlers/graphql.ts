import { HttpResponse } from 'msw';
import { graphql, type GraphQLHandler, type GraphQLVariables } from 'msw/graphql';
import type { MockConversation, MockDiscussionConversation, MockFailureKind, MockFailureOperation, MockInbox, MockIssueConversation, MockPullRequestConversation, MockThread } from '../data/generate-inbox';
import type { AccountName } from '../accounts';
import type { MockState } from '../mock-state';
import { authenticate } from './accepted-token';
import { type ActivityRef, commitShape, discussionActivityShape, discussionSearchNode, discussionShape, discussionStateShape, issueActivityShape, issueShape, issueStateShape, pullRequestChecksShape, pullRequestShape } from './graphql-shapes';

export const SLOW_DELAY_MS = 3000;
const INITIAL_RATE_LIMIT = 5000;
const SEARCH_LIMIT = 5;

export interface GraphqlHandlerOptions {
  sleep?: (ms: number) => Promise<void>;
}

interface GraphqlError {
  type: string;
  path: string[];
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
  resolve(inbox: MockInbox, variables: GraphQLVariables, changed: () => void): Outcome;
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
    case 'branchProtected':
      // GitHub's own wording for this refusal is not on record; the app shows whatever message it gets.
      return failed({ path, message: 'Cannot delete this branch: it is protected by a branch protection rule.' });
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

function findConversation<K extends MockConversation['kind']>(inbox: MockInbox, variables: GraphQLVariables, kind: K): Extract<MockConversation, { kind: K }> | null {
  return (findThread(inbox, variables, kind)?.conversation as Extract<MockConversation, { kind: K }> | undefined) ?? null;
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

function parseSearchQuery(query: unknown): { repo: string; title: string } | null {
  const match = /^repo:(\S+)\s+in:title\s+"(.*)"$/.exec(typeof query === 'string' ? query.trim() : '');
  if (!match) {
    return null;
  }
  return { repo: match[1], title: match[2].replaceAll('\\"', '"') };
}

function findPullRequestByRef(inbox: MockInbox, refId: unknown): { thread: MockThread; pullRequest: MockPullRequestConversation } | null {
  for (const thread of inbox.threads) {
    const conversation = thread.conversation;
    if (conversation.kind === 'pullRequest' && conversation.headRef?.id === refId) {
      return { thread, pullRequest: conversation };
    }
  }
  return null;
}

const repositoryOperations: Operation[] = [
  {
    name: 'IssueConversation',
    kind: 'query',
    path: ['repository', 'issue'],
    repoOf: (_inbox, variables) => repoName(variables),
    resolve: (inbox, variables) => lookup(inbox, variables, 'issue', 'issue', 'an Issue', (issue) => issueShape(issue, variables.after as string | null | undefined)),
    failable: { operation: 'conversation', threadOf: (inbox, variables) => findThread(inbox, variables, 'issue') },
  },
  {
    name: 'PullRequestConversation',
    kind: 'query',
    path: ['repository', 'pullRequest'],
    repoOf: (_inbox, variables) => repoName(variables),
    resolve: (inbox, variables) => lookup(inbox, variables, 'pullRequest', 'pullRequest', 'a PullRequest', (pullRequest) => pullRequestShape(pullRequest, variables.after as string | null | undefined)),
    failable: { operation: 'conversation', threadOf: (inbox, variables) => findThread(inbox, variables, 'pullRequest') },
  },
  {
    name: 'PullRequestChecks',
    kind: 'query',
    path: ['repository', 'pullRequest'],
    repoOf: (_inbox, variables) => repoName(variables),
    resolve: (inbox, variables) => lookup(inbox, variables, 'pullRequest', 'pullRequest', 'a PullRequest', (pullRequest) => pullRequestChecksShape(pullRequest.checks)),
    failable: { operation: 'checks', threadOf: (inbox, variables) => findThread(inbox, variables, 'pullRequest') },
  },
  {
    name: 'DiscussionConversation',
    kind: 'query',
    path: ['repository', 'discussion'],
    repoOf: (_inbox, variables) => repoName(variables),
    resolve: (inbox, variables) => lookup(inbox, variables, 'discussion', 'discussion', 'a Discussion', (discussion) => discussionShape(discussion, variables.after as string | null | undefined)),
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
      const commit = threadsOf(inbox, repoName(variables)).find((thread) => thread.conversation.kind === 'commit' && thread.conversation.oid === variables.oid)?.conversation;
      if (commit?.kind !== 'commit') {
        return notFound(['repository', 'object'], `Could not resolve to an object with the oid of ${String(variables.oid)}.`);
      }
      return { value: commitShape(commit) };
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
  repoOf: (inbox, variables) => findPullRequestByRef(inbox, variables.refId)?.thread.notification.repository.full_name ?? null,
  resolve: (inbox, variables, changed) => {
    const found = findPullRequestByRef(inbox, variables.refId);
    if (!found) {
      return notFound(['deleteRef'], `Could not resolve to a node with the global id of '${String(variables.refId)}'.`);
    }
    found.pullRequest.headRef = null;
    changed();
    return { value: { clientMutationId: null } };
  },
  failable: { operation: 'deleteRef', threadOf: (inbox, variables) => findPullRequestByRef(inbox, variables.refId)?.thread ?? null },
};

function wrap(path: string[], value: unknown): Record<string, unknown> {
  return path.reduceRight<unknown>((inner, key) => ({ [key]: inner }), value) as Record<string, unknown>;
}

type ActivityField = 'issueOrPullRequest' | 'discussion';

interface ActivityAlias {
  alias: string;
  field: ActivityField;
  variables: GraphQLVariables;
}

const ACTIVITY_ALIAS = /\b(t(\d+))\s*:\s*repository\s*\(\s*owner\s*:\s*\$o\2\s*,\s*name\s*:\s*\$n\2\s*\)\s*\{\s*(issueOrPullRequest|discussion)\s*\(\s*number\s*:\s*\$k\2\s*\)/g;

/** The aliases of an `ActivityBatch` or `StateBatch` query, each with the owner, name, and number of its variables. */
function activityAliases(query: string, variables: GraphQLVariables): ActivityAlias[] {
  return [...query.matchAll(ACTIVITY_ALIAS)].map(([, alias, index, field]) => ({
    alias,
    field: field as ActivityField,
    variables: { owner: variables[`o${index}`], name: variables[`n${index}`], number: variables[`k${index}`] },
  }));
}

/** What a batch answers per alias: the activity shapes, or the state shapes without a timeline. */
interface BatchShapes {
  issue: (conversation: MockIssueConversation | MockPullRequestConversation, login: string, ref: ActivityRef) => object;
  discussion: (discussion: MockDiscussionConversation, login: string, ref: ActivityRef) => object;
}

const ACTIVITY_SHAPES: BatchShapes = { issue: issueActivityShape, discussion: discussionActivityShape };
const STATE_SHAPES: BatchShapes = { issue: issueStateShape, discussion: discussionStateShape };

function resolveActivity(inbox: MockInbox, { field, variables }: ActivityAlias, shapes: BatchShapes): Outcome {
  const ref: ActivityRef = { owner: String(variables.owner), name: String(variables.name), number: Number(variables.number) };
  if (field === 'discussion') {
    return lookup(inbox, variables, 'discussion', 'discussion', 'a Discussion', (discussion) => shapes.discussion(discussion, inbox.user.login, ref));
  }
  const missing = repoMissing(inbox, variables);
  if (missing) {
    return missing;
  }
  const conversation = findConversation(inbox, variables, 'issue') ?? findConversation(inbox, variables, 'pullRequest');
  if (!conversation) {
    return notFound(['repository', 'issueOrPullRequest'], `Could not resolve to an issue or pull request with the number of ${String(variables.number)}.`);
  }
  return { value: shapes.issue(conversation, inbox.user.login, ref) };
}

/** Answers every alias of an `ActivityBatch` or `StateBatch` query. A failed alias is null or holds a null field, with its error under the alias path. */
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

function bearerToken(request: Request): string | null {
  const header = request.headers.get('authorization');
  if (!header) {
    return null;
  }
  return header.replace(/^(token|bearer)\s+/i, '').trim() || null;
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
      return respond(account, query, variables, extra);
    });
  }

  function handle(operation: Operation) {
    return register(operation.name, operation.kind, (account, _query, variables, extra) => {
      const { inbox } = state.accounts[account];
      const repo = operation.repoOf(inbox, variables);
      const forbidden = state.scenario === 'forbidden-repo' && repo !== null && repo === findForbiddenRepo(inbox);
      const { failable } = operation;
      const failure = forbidden || !failable ? undefined : failable.threadOf(inbox, variables)?.failure;
      if (failure !== undefined && failure.operation === failable?.operation && repo !== null) {
        return failureResponse(failure.kind, operation.path, repo, extra);
      }
      const outcome: Outcome = forbidden ? { error: { type: 'FORBIDDEN', path: operation.path, message: `Resource not accessible by personal access token for ${repo}` } } : operation.resolve(inbox, variables, () => state.touch(account));

      if ('error' in outcome) {
        const { error } = outcome;
        return HttpResponse.json({ data: { ...wrap(error.path, null), ...extra }, errors: [error] });
      }
      return HttpResponse.json({ data: { ...wrap(operation.path, outcome.value), ...extra } });
    });
  }

  function registerBatch(name: string, shapes: BatchShapes) {
    return register(name, 'query', (account, query, variables, extra) => {
      const { data, errors } = batchAnswer(state, state.accounts[account].inbox, query, variables, shapes);
      return HttpResponse.json(errors.length > 0 ? { data: { ...data, ...extra }, errors } : { data: { ...data, ...extra } });
    });
  }

  const batches = [registerBatch('ActivityBatch', ACTIVITY_SHAPES), registerBatch('StateBatch', STATE_SHAPES)];

  return [...[...repositoryOperations, findDiscussion, deleteRef].map(handle), ...batches];
}
