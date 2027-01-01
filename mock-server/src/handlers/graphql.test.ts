import { getResponse } from 'msw';
import { applyTick } from '../control';
import { CI_ONLY_BRANCH, CI_PULL_REQUEST_BRANCH, WAITING_ONLY_BRANCH, generateInbox, pullRequestsOf, type MockConversation, type MockConversationOnlyItem, type MockInbox, type MockThread } from '../data/generate-inbox';
import { createMockState, type MockState, type Scenario } from '../mock-state';
import { createGraphqlHandlers, findForbiddenRepo, FIRST_ANSWER_GRACE_MS, SLOW_DELAY_MS } from './graphql';
import { createRestHandlers } from './rest';
import { PAGE_SIZE } from './graphql-shapes';

const BASE_URL = 'http://127.0.0.1:4010';
const ENDPOINT = `${BASE_URL}/graphql`;

const queries: Record<string, string> = {
  IssueConversation: 'query IssueConversation($owner: String!, $name: String!, $number: Int!, $after: String) { rateLimit { cost remaining } repository(owner: $owner, name: $name) { issue(number: $number) { title } } }',
  PullRequestConversation: 'query PullRequestConversation($owner: String!, $name: String!, $number: Int!, $after: String) { rateLimit { cost remaining } repository(owner: $owner, name: $name) { pullRequest(number: $number) { title } } }',
  PullRequestHead: 'query PullRequestHead($owner: String!, $name: String!, $number: Int!) { rateLimit { cost remaining } repository(owner: $owner, name: $name) { pullRequest(number: $number) { merged } } }',
  PullRequestChecks: 'query PullRequestChecks($owner: String!, $name: String!, $number: Int!) { rateLimit { cost remaining } repository(owner: $owner, name: $name) { pullRequest(number: $number) { state mergeable statusCheckRollup { state } } } }',
  IssueDetails: 'query IssueDetails($owner: String!, $name: String!, $number: Int!) { rateLimit { cost remaining } repository(owner: $owner, name: $name) { issue(number: $number) { milestone { title url } } } }',
  PullRequestDetails: 'query PullRequestDetails($owner: String!, $name: String!, $number: Int!) { rateLimit { cost remaining } repository(owner: $owner, name: $name) { pullRequest(number: $number) { baseRefName headRefName } } }',
  DiscussionConversation: 'query DiscussionConversation($owner: String!, $name: String!, $number: Int!, $after: String) { rateLimit { cost remaining } repository(owner: $owner, name: $name) { discussion(number: $number) { title } } }',
  CommitConversation: 'query CommitConversation($owner: String!, $name: String!, $oid: GitObjectID!) { rateLimit { cost remaining } repository(owner: $owner, name: $name) { object(oid: $oid) { oid } } }',
  CommitPullRequests:
    'query CommitPullRequests($owner: String!, $name: String!, $oid: GitObjectID!) { rateLimit { cost remaining } repository(owner: $owner, name: $name) { object(oid: $oid) { ... on Commit { associatedPullRequests(first: 10) { nodes { number } } } } } }',
  BranchPullRequestsBatch:
    'query BranchPullRequestsBatch($o0: String!, $n0: String!, $b0: String!, $o1: String!, $n1: String!, $b1: String!) { rateLimit { cost remaining } t0: repository(owner: $o0, name: $n0) { pullRequests(headRefName: $b0, first: 10, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes { number } } } t1: repository(owner: $o1, name: $n1) { pullRequests(headRefName: $b1, first: 10, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes { number } } } }',
  FindDiscussion: 'query FindDiscussion($query: String!) { rateLimit { cost remaining } search(type: DISCUSSION, first: 5, query: $query) { nodes { ... on Discussion { number } } } }',
  WorkflowWaits: 'query WorkflowWaits { rateLimit { cost remaining } viewer { pullRequests(first: 50, states: OPEN, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { number } } } }',
  DeleteRef: 'mutation DeleteRef($refId: ID!) { deleteRef(input: { refId: $refId }) { clientMutationId } }',
};

/** The project event count every issue and pull request conversation query asks for. */
const PROJECT_EVENT_COUNT = 'projectEvents: timelineItems(itemTypes: [ADDED_TO_PROJECT_V2_EVENT]) { filteredCount }';
/** The project part the conversation queries carry when the Read project changes setting is on. */
const PROJECT_EVENT_PART = 'timelineItems { nodes { ... on AddedToProjectV2Event { id } } }';

function withField(operation: 'IssueConversation' | 'PullRequestConversation', field: string) {
  return queries[operation].replace('{ title }', `{ title ${field} }`);
}

interface GraphqlBody {
  // Responses are asserted by path, so the payload stays loosely typed.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  data?: Record<string, any> | null;
  errors?: { type: string; path?: (string | number)[]; message: string }[];
  message?: string;
}

async function run(state: MockState, operationName: string, variables: Record<string, unknown>, options: { token?: string | null; sleep?: (ms: number) => Promise<void>; query?: string } = {}) {
  const { sleep, query = queries[operationName] } = options;
  // A query with the project part needs a token that can read projects.
  const { token = query.includes('... on AddedToProjectV2Event') ? 'ghp_read_project_mainuser' : 'ghp_mainuser' } = options;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (token !== null) {
    headers.authorization = `token ${token}`;
  }
  const request = new Request(ENDPOINT, { method: 'POST', headers, body: JSON.stringify({ query, variables, operationName }) });
  const response = await getResponse(createGraphqlHandlers(state, { sleep }), request, { baseUrl: BASE_URL });
  if (!response) {
    throw new Error(`No handler matched ${operationName}`);
  }
  return { status: response.status, body: (await response.json()) as GraphqlBody };
}

interface BatchTarget {
  owner: string;
  name: string;
  number: number;
  field: 'issueOrPullRequest' | 'discussion';
  /** The `ActivityPages` cursor. */
  before?: string;
}

const fragments = {
  issueOrPullRequest: { name: 'IssueActivityFields', text: 'fragment IssueActivityFields on IssueOrPullRequest {\n  __typename\n}\n' },
  discussion: { name: 'DiscussionActivityFields', text: 'fragment DiscussionActivityFields on Discussion {\n  body\n}\n' },
};

/** A batch query laid out the way the Rust client builds it, with stand-in fragment bodies. */
function batchQuery(targets: BatchTarget[], operation: string): { query: string; variables: Record<string, unknown> } {
  const params = targets.map((_, index) => `$o${index}: String!, $n${index}: String!, $k${index}: Int!`).join(', ');
  const fields = targets.map(({ field }, index) => `  t${index}: repository(owner: $o${index}, name: $n${index}) { ${field}(number: $k${index}) { ...${fragments[field].name} } }\n`).join('');
  const used = (['issueOrPullRequest', 'discussion'] as const).filter((field) => targets.some((target) => target.field === field));
  const query = `query ${operation}(${params}) {\n  rateLimit { cost remaining }\n${fields}}\n${used.map((field) => `\n${fragments[field].text}`).join('')}`;
  const variables = Object.fromEntries(targets.flatMap(({ owner, name, number, before }, index) => [[`o${index}`, owner], [`n${index}`, name], [`k${index}`, number], ...(before === undefined ? [] : [[`c${index}`, before]])]));
  return { query, variables };
}

async function runBatch(state: MockState, targets: BatchTarget[], operation = 'ActivityBatch') {
  const { query, variables } = batchQuery(targets, operation);
  const request = new Request(ENDPOINT, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'token ghp_mainuser' }, body: JSON.stringify({ query, variables, operationName: operation }) });
  const response = await getResponse(createGraphqlHandlers(state), request, { baseUrl: BASE_URL });
  if (!response) {
    throw new Error(`No handler matched ${operation}`);
  }
  return { status: response.status, body: (await response.json()) as GraphqlBody };
}

function split(fullName: string): { owner: string; name: string } {
  const [owner, name] = fullName.split('/');
  return { owner, name };
}

function threadOfKind<K extends MockConversation['kind']>(inbox: MockInbox, kind: K, predicate: (conversation: Extract<MockConversation, { kind: K }>) => boolean = () => true) {
  const thread = inbox.threads.find((candidate) => candidate.conversation.kind === kind && predicate(candidate.conversation as Extract<MockConversation, { kind: K }>));
  if (!thread) {
    throw new Error(`No ${kind} thread in the seeded inbox`);
  }
  return { thread, conversation: thread.conversation as Extract<MockConversation, { kind: K }>, ...split(thread.notification.repository.full_name) };
}

function createState(): MockState {
  return createMockState({ seed: 1, threadCount: 200 });
}

describe('createGraphqlHandlers operations', () => {
  const cases: { operation: string; found: (state: MockState) => Record<string, unknown>; field: string[] }[] = [
    {
      operation: 'IssueConversation',
      field: ['repository', 'issue'],
      found: (s) => {
        const t = threadOfKind(s.accounts.mainuser.inbox, 'issue');
        return { owner: t.owner, name: t.name, number: t.conversation.number };
      },
    },
    {
      operation: 'PullRequestConversation',
      field: ['repository', 'pullRequest'],
      found: (s) => {
        const t = threadOfKind(s.accounts.mainuser.inbox, 'pullRequest');
        return { owner: t.owner, name: t.name, number: t.conversation.number };
      },
    },
    {
      operation: 'DiscussionConversation',
      field: ['repository', 'discussion'],
      found: (s) => {
        const t = threadOfKind(s.accounts.mainuser.inbox, 'discussion');
        return { owner: t.owner, name: t.name, number: t.conversation.number };
      },
    },
    {
      operation: 'CommitConversation',
      field: ['repository', 'object'],
      found: (s) => {
        const t = threadOfKind(s.accounts.mainuser.inbox, 'commit');
        return { owner: t.owner, name: t.name, oid: t.conversation.oid };
      },
    },
  ];

  it.each(cases)('should return data for an existing thread on $operation', async ({ operation, found, field }) => {
    const state = createState();

    const { status, body } = await run(state, operation, found(state));

    expect(status).toBe(200);
    expect(body.errors).toBeUndefined();
    expect(body.data?.[field[0]][field[1]]).not.toBeNull();
  });

  it.each(cases)('should return NOT_FOUND for an unknown thread on $operation', async ({ operation, found, field }) => {
    const state = createState();
    const variables = { ...found(state), number: 999_999, oid: 'f'.repeat(40) };

    const { body } = await run(state, operation, variables);

    expect(body.data?.[field[0]][field[1]]).toBeNull();
    expect(body.errors?.[0]).toMatchObject({ type: 'NOT_FOUND', path: field });
  });

  it('should return NOT_FOUND with a null repository for an unknown repository', async () => {
    const { body } = await run(createState(), 'IssueConversation', { owner: 'nobody', name: 'nothing', number: 1 });

    expect(body.data?.repository).toBeNull();
    expect(body.errors?.[0]).toMatchObject({ type: 'NOT_FOUND', path: ['repository'] });
  });

  it('should return NOT_FOUND when the number belongs to a different thread type', async () => {
    const state = createState();
    const pr = threadOfKind(state.accounts.mainuser.inbox, 'pullRequest');

    const { body } = await run(state, 'IssueConversation', { owner: pr.owner, name: pr.name, number: pr.conversation.number });

    expect(body.errors?.[0]).toMatchObject({ type: 'NOT_FOUND' });
  });
});

describe('project events in conversation queries', () => {
  it.each([
    { kind: 'issue', operation: 'IssueConversation', field: 'issue' },
    { kind: 'pullRequest', operation: 'PullRequestConversation', field: 'pullRequest' },
  ] as const)('should return the project-event count without project fields by default for $kind', async ({ kind, operation, field }) => {
    const state = createState();
    const { conversation, owner, name } = threadOfKind(state.accounts.mainuser.inbox, kind, (candidate) =>
      candidate.timeline.some((item) => item.type === 'added-to-project' || item.type === 'removed-from-project' || item.type === 'project-status-changed' || (kind === 'issue' && item.type === 'converted-from-draft'))
    );
    const projectEvents = conversation.timeline.filter((item) => item.type === 'added-to-project' || item.type === 'removed-from-project' || item.type === 'project-status-changed' || (kind === 'issue' && item.type === 'converted-from-draft'));
    const variables = { owner, name, number: conversation.number };
    const query = withField(operation, PROJECT_EVENT_COUNT);

    const { body } = await run(state, operation, variables, { query });
    const result = body.data?.repository[field];

    expect(result.projectEvents.filteredCount).toBe(projectEvents.length);
    expect(result.timelineItems.nodes.filter(({ __typename }: { __typename: string }) => ['AddedToProjectV2Event', 'RemovedFromProjectV2Event', 'ProjectV2ItemStatusChangedEvent', 'ConvertedFromDraftEvent'].includes(__typename))).toEqual([]);
  });

  it('should include project events when the query contains the optional fragments', async () => {
    const state = createState();
    const { conversation, owner, name } = threadOfKind(state.accounts.mainuser.inbox, 'issue', (candidate) => candidate.timeline.some((item) => item.type === 'added-to-project'));

    const { body } = await run(
      state,
      'IssueConversation',
      {
        owner,
        name,
        number: conversation.number,
      },
      {
        query: withField('IssueConversation', PROJECT_EVENT_PART),
      }
    );

    expect(body.data?.repository.issue.timelineItems.nodes).toEqual(expect.arrayContaining([expect.objectContaining({ __typename: 'AddedToProjectV2Event' })]));
  });
});

describe('project scope', () => {
  const projectQuery = withField('IssueConversation', PROJECT_EVENT_PART);

  function projectIssue(state: MockState) {
    const { conversation, owner, name } = threadOfKind(state.accounts.mainuser.inbox, 'issue', (candidate) => candidate.timeline.some((item) => item.type === 'added-to-project'));
    return { owner, name, number: conversation.number };
  }

  it('should fail the whole query with INSUFFICIENT_SCOPES when the token lacks read:project', async () => {
    const state = createState();

    const { status, body } = await run(state, 'IssueConversation', projectIssue(state), { query: projectQuery, token: 'ghp_mainuser' });

    expect(status).toBe(200);
    expect(body.data).toBeNull();
    expect(body.errors).toEqual([expect.objectContaining({ type: 'INSUFFICIENT_SCOPES', message: expect.stringContaining("only been granted the: ['notifications', 'read:org', 'repo']") })]);
    expect(body.errors?.[0].path).toBeUndefined();
  });

  it('should return project rows for a token with read:project', async () => {
    const state = createState();

    const { body } = await run(state, 'IssueConversation', projectIssue(state), { query: projectQuery, token: 'ghp_read_project_mainuser' });

    expect(body.errors).toBeUndefined();
    expect(body.data?.repository.issue.timelineItems.nodes).toEqual(expect.arrayContaining([expect.objectContaining({ __typename: 'AddedToProjectV2Event' })]));
  });

  it('should answer a query without the project part for a token that lacks read:project', async () => {
    const state = createState();

    const { body } = await run(state, 'IssueConversation', projectIssue(state), { query: withField('IssueConversation', PROJECT_EVENT_COUNT) });

    expect(body.errors).toBeUndefined();
    expect(body.data?.repository.issue).toBeTruthy();
  });
});

describe('details queries', () => {
  function detailsCase(state: MockState, title: string) {
    const thread = state.accounts.mainuser.inbox.threads.find((candidate) => candidate.notification.subject.title === title);
    if (!thread || !('number' in thread.conversation)) {
      throw new Error(`No mock case titled ${title}`);
    }
    return { ...split(thread.notification.repository.full_name), number: thread.conversation.number };
  }

  it('should answer the reviewer case with its requests and reviews', async () => {
    const state = createState();

    const { body } = await run(state, 'PullRequestDetails', detailsCase(state, 'Details: every reviewer status'));

    type Request = { asCodeOwner: boolean; requestedReviewer: { __typename: string; login?: string; teamName?: string } };
    type Review = { state: string; author: { login: string } };
    const pullRequest = body.data?.repository.pullRequest;
    const requests = pullRequest.reviewRequests.nodes.map(({ asCodeOwner, requestedReviewer }: Request) => [requestedReviewer.__typename, requestedReviewer.login ?? requestedReviewer.teamName, asCodeOwner]);
    const reviews = (nodes: Review[]) => nodes.map(({ state: reviewState, author }) => [author.login, reviewState]);
    expect(requests).toEqual([
      ['User', 'bob-codes', false],
      ['User', 'frank-qa', true],
      ['Team', 'platform', false],
    ]);
    expect(reviews(pullRequest.latestOpinionatedReviews.nodes)).toEqual([
      ['carol-eng', 'APPROVED'],
      ['dave-ops', 'CHANGES_REQUESTED'],
    ]);
    // The approver's later comment is their latest review, and nobody with a pending request is listed.
    expect(reviews(pullRequest.latestReviews.nodes)).toEqual([
      ['carol-eng', 'COMMENTED'],
      ['dave-ops', 'CHANGES_REQUESTED'],
      ['erin-ui', 'COMMENTED'],
    ]);
  });

  const projectItems = 'projectItems(first: 20) { nodes { isArchived } }';
  const refused = { error: 'INSUFFICIENT_SCOPES', at: 'projectItems', projects: undefined };
  const scopeCases: [token: string, asked: boolean, answer: string, expected: object][] = [
    ['ghp_mainuser', true, 'a refusal', refused],
    ['ghp_mainuser', false, 'no projects', { error: undefined, at: undefined, projects: undefined }],
    ['ghp_read_project_mainuser', true, 'the projects', { error: undefined, at: undefined, projects: ['Roadmap', 'Sprint board'] }],
  ];

  it.each(scopeCases)('should answer %s, project fields asked: %s, with %s', async (token, asked, _answer, expected) => {
    const state = createState();
    const variables = detailsCase(state, 'Details: assignee, milestone, project, and linked pull request');
    const query = asked ? queries.IssueDetails.replace('milestone {', `${projectItems} milestone {`) : queries.IssueDetails;

    const { body } = await run(state, 'IssueDetails', variables, { token, query });

    const error = body.errors?.[0] as { type: string; locations: { column: number }[] } | undefined;
    const nodes: { project: { title: string } }[] | undefined = body.data?.repository.issue.projectItems?.nodes;
    expect({
      error: error?.type,
      // The stand-in query is one line, so the column alone places the error.
      at: error && query.slice(error.locations[0].column - 1).split('(')[0],
      projects: nodes?.map(({ project }) => project.title),
    }).toEqual(expected);
  });
});

describe('CommitPullRequests', () => {
  it.each(['mainuser', 'otheruser'] as const)('should give the failed run of a pull request an open pull request that %s opened', async (account) => {
    const state = createState();
    const workflowRun = state.accounts[account].inbox.workflowRuns.find((candidate) => candidate.event === 'pull_request');
    if (!workflowRun) {
      throw new Error('No pull request run in the seeded inbox');
    }
    const token = account === 'mainuser' ? 'ghp_mainuser' : 'ghp_otheruser';

    const { body } = await run(state, 'CommitPullRequests', { ...split(workflowRun.repository.full_name), oid: workflowRun.head_sha }, { token });

    const [found] = body.data?.repository.object.associatedPullRequests.nodes ?? [];
    const { conversation } = threadOfKind(state.accounts[account].inbox, 'pullRequest', ({ htmlUrl }) => htmlUrl.endsWith(`${workflowRun.repository.full_name}/pull/${found.number}`));
    expect(conversation.checks?.state).toBe('FAILURE');
    expect(body.data?.repository.object.associatedPullRequests.nodes).toEqual([expect.objectContaining({ viewerDidAuthor: true, state: 'OPEN', headRefName: workflowRun.head_branch, headRefOid: workflowRun.head_sha })]);
  });
});

describe('BranchPullRequestsBatch', () => {
  it("should answer each branch with the pull request of its run, whose newest commit is the run's, and a missing repository with its own error", async () => {
    const state = createState();
    const workflowRun = state.accounts.mainuser.inbox.workflowRuns.find((candidate) => candidate.event === 'pull_request');
    if (!workflowRun) {
      throw new Error('No pull request run in the seeded inbox');
    }
    const { owner, name } = split(workflowRun.repository.full_name);

    const { body } = await run(state, 'BranchPullRequestsBatch', { o0: owner, n0: name, b0: workflowRun.head_branch, o1: owner, n1: 'no-such-repository', b1: 'main' });

    expect(body.data?.t0.pullRequests.nodes).toEqual([expect.objectContaining({ headRefName: workflowRun.head_branch, headRefOid: workflowRun.head_sha })]);
    expect(body.data?.t1).toBeNull();
    expect(body.errors).toEqual([expect.objectContaining({ type: 'NOT_FOUND', path: ['t1'] })]);
  });
});

describe('CI pull requests', () => {
  function onBranch(state: MockState, branch: string) {
    const { inbox } = state.accounts.mainuser;
    const found = pullRequestsOf(inbox).find(({ conversation }) => conversation.headRefName === branch);
    const failedRun = inbox.workflowRuns.find(
      (candidate) => candidate.head_branch === branch && candidate.conclusion === 'failure' && candidate.repository.full_name === found?.repository.full_name && candidate.triggering_actor?.login === 'mainuser'
    );
    if (!found || !failedRun) {
      throw new Error(`No pull request with a failed run on ${branch}`);
    }
    return { ...split(found.repository.full_name), number: found.conversation.number, sha: failedRun.head_sha };
  }

  it.each([
    [CI_PULL_REQUEST_BRANCH, 'own-merge'],
    [CI_ONLY_BRANCH, 'ci-merged'],
  ] as const)('should find the pull request of %s by branch and by its run commit, also after %s', async (branch, mergeTick) => {
    const state = createState();
    const { owner, name, number, sha } = onBranch(state, branch);
    const byBranch = async () => (await run(state, 'BranchPullRequestsBatch', { o0: owner, n0: name, b0: branch, o1: owner, n1: name, b1: 'no-such-branch' })).body.data?.t0.pullRequests.nodes;
    const byCommit = async () => (await run(state, 'CommitPullRequests', { owner, name, oid: sha })).body.data?.repository.object.associatedPullRequests.nodes;
    const expected = (prState: string) => [expect.objectContaining({ number, state: prState, headRefName: branch, headRefOid: sha, viewerDidAuthor: true })];

    expect(await byBranch()).toEqual(expected('OPEN'));
    expect(await byCommit()).toEqual(expected('OPEN'));

    applyTick(state, 'mainuser', mergeTick);

    expect(await byBranch()).toEqual(expected('MERGED'));
    expect(await byCommit()).toEqual(expected('MERGED'));
  });

  it('should answer every pull request query about the one with no notification', async () => {
    const state = createState();
    const { owner, name, number } = onBranch(state, CI_ONLY_BRANCH);
    const target = { owner, name, number };
    const batch = async (operation: string) => (await runBatch(state, [{ ...target, field: 'issueOrPullRequest' }], operation)).body.data?.t0.issueOrPullRequest;

    for (const operation of ['PullRequestConversation', 'PullRequestReviewThreads', 'PullRequestHead', 'PullRequestChecks']) {
      const { body } = await run(state, operation, target, { query: queries[operation] ?? queries.PullRequestHead.replace('PullRequestHead', operation) });
      expect(body.errors).toBeUndefined();
      expect(body.data?.repository.pullRequest).not.toBeNull();
    }
    expect((await run(state, 'PullRequestChecks', target)).body.data?.repository.pullRequest.updatedAt).toEqual(expect.any(String));
    expect((await batch('CheckStatusBatch')).commits.nodes[0].commit.statusCheckRollup).toEqual({ state: 'FAILURE' });
    expect((await batch('BranchBatch')).headRef).not.toBeNull();

    const { id } = (await run(state, 'PullRequestHead', target)).body.data?.repository.pullRequest.headRef ?? {};
    const deleted = await run(state, 'DeleteRef', { refId: id });

    expect(deleted.body.errors).toBeUndefined();
    expect((await batch('BranchBatch')).headRef).toBeNull();
  });
});

describe('WorkflowWaits', () => {
  it("should answer the user's open pull requests, of which two wait, one with a notification and one without", async () => {
    const state = createState();
    const { inbox } = state.accounts.mainuser;

    const { body } = await run(state, 'WorkflowWaits', {});
    const nodes: Record<string, any>[] = body.data?.viewer.pullRequests.nodes; // eslint-disable-line @typescript-eslint/no-explicit-any
    const waiting = nodes.filter((node) => node.commits.nodes[0].commit.checkSuites.nodes.some((suite: { conclusion: string }) => suite.conclusion === 'ACTION_REQUIRED'));
    const notified = (branch: string) => pullRequestsOf(inbox).find(({ conversation }) => conversation.headRefName === branch)?.thread != null;

    expect(nodes.every((node) => node.viewerDidAuthor && node.state === 'OPEN')).toBe(true);
    expect(waiting.map((node) => node.headRefName).sort()).toEqual([WAITING_ONLY_BRANCH, CI_PULL_REQUEST_BRANCH].sort());
    expect([notified(CI_PULL_REQUEST_BRANCH), notified(WAITING_ONLY_BRANCH)]).toEqual([true, false]);
    for (const node of waiting) {
      expect(['WRITE', 'ADMIN']).toContain(node.baseRepository.viewerPermission);
      expect(node.waitRepository).toEqual({
        name: expect.any(String),
        nameWithOwner: expect.stringMatching(/^mainuser\/.+/),
        url: expect.stringContaining('https://github.com/mainuser/'),
        isPrivate: expect.any(Boolean),
        owner: { __typename: 'User', login: 'mainuser', avatarUrl: expect.any(String) },
      });
    }
  });
});

describe('FindDiscussion', () => {
  it('should return discussions in the repository whose title matches', async () => {
    const state = createState();
    const { conversation, thread } = threadOfKind(state.accounts.mainuser.inbox, 'discussion');
    const repo = thread.notification.repository.full_name;

    const { body } = await run(state, 'FindDiscussion', { query: `repo:${repo} in:title "${conversation.title}"` });

    expect(body.data?.search.nodes.map((node: { number: number }) => node.number)).toContain(conversation.number);
  });

  it('should return no nodes when no title matches', async () => {
    const state = createState();
    const { thread } = threadOfKind(state.accounts.mainuser.inbox, 'discussion');

    const { body } = await run(state, 'FindDiscussion', { query: `repo:${thread.notification.repository.full_name} in:title "zzz no such title"` });

    expect(body.data?.search.nodes).toEqual([]);
  });
});

describe('PullRequestChecks', () => {
  type Rollup = {
    state: string;
    contexts: {
      totalCount: number;
      nodes: {
        __typename: string;
        name?: string;
        context?: string;
        status?: string;
        conclusion?: string | null;
        completedAt?: string | null;
        isRequired: boolean;
        checkSuite?: { workflowRun: { event: string; workflow: { name: string } } | null; app: { name: string } };
      }[];
    };
  } | null;

  async function rollupOf(state: MockState, predicate: (checks: NonNullable<MockConversation & { kind: 'pullRequest' }>['checks']) => boolean) {
    const { conversation, owner, name } = threadOfKind(state.accounts.mainuser.inbox, 'pullRequest', (pr) => predicate(pr.checks));
    const { body } = await run(state, 'PullRequestChecks', { owner, name, number: conversation.number });
    return (body.data?.repository.pullRequest as { statusCheckRollup: Rollup }).statusCheckRollup;
  }

  it('should report merge conflicts and clean pull requests correctly', async () => {
    const state = createState();
    const conflict = threadOfKind(state.accounts.mainuser.inbox, 'pullRequest', (pr) => pr.mergeConflicts === true);
    const clean = threadOfKind(state.accounts.mainuser.inbox, 'pullRequest', (pr) => pr.checks?.state === 'SUCCESS' && !pr.mergeConflicts);

    const conflictedResponse = await run(state, 'PullRequestChecks', { owner: conflict.owner, name: conflict.name, number: conflict.conversation.number });
    const cleanResponse = await run(state, 'PullRequestChecks', { owner: clean.owner, name: clean.name, number: clean.conversation.number });

    expect(conflictedResponse.body.data?.repository.pullRequest).toMatchObject({ state: 'OPEN', mergeable: 'CONFLICTING' });
    expect(cleanResponse.body.data?.repository.pullRequest).toMatchObject({ mergeable: 'MERGEABLE' });
    expect(conflict.thread.notification.repository.full_name).not.toBe('mock-org/mock-cases');
  });

  it('should return a failing pull request with one check of every state GitHub shows', async () => {
    const rollup = await rollupOf(createState(), (checks) => checks?.state === 'FAILURE');

    const nodes = rollup?.contexts.nodes ?? [];
    const runs = nodes.filter((node) => node.__typename === 'CheckRun');
    expect(rollup?.state).toBe('FAILURE');
    expect(rollup?.contexts.totalCount).toBe(nodes.length);
    expect(runs.find((node) => node.conclusion === 'FAILURE')?.isRequired).toBe(true);
    expect(runs.find((node) => node.conclusion === 'CANCELLED')?.isRequired).toBe(true);
    expect(runs.some((node) => node.conclusion === 'SUCCESS')).toBe(true);
    expect(runs.some((node) => node.conclusion === 'SKIPPED')).toBe(true);
    expect(runs.find((node) => node.status === 'IN_PROGRESS')).toMatchObject({ conclusion: null, completedAt: null });
    expect(runs.find((node) => node.checkSuite?.workflowRun === null)?.checkSuite?.app.name).toBe('Vercel');
    expect(runs.find((node) => node.name === 'test-rust (macos-latest)')?.checkSuite?.workflowRun).toEqual({ event: 'pull_request', workflow: { name: 'CI' } });
    expect(nodes.filter((node) => node.__typename === 'StatusContext')).toHaveLength(1);
  });

  it('should return a passing pull request with successful checks only', async () => {
    const rollup = await rollupOf(createState(), (checks) => checks?.state === 'SUCCESS');

    expect(rollup?.state).toBe('SUCCESS');
    expect(rollup?.contexts.nodes.every((node) => node.conclusion === 'SUCCESS')).toBe(true);
  });

  it('should return a null rollup for the pull request without checks', async () => {
    const rollup = await rollupOf(createState(), (checks) => checks === null);

    expect(rollup).toBeNull();
  });

  it('should seed exactly one failing pull request', () => {
    const inbox = createState().accounts.mainuser.inbox;

    const failing = inbox.threads.filter((thread) => thread.conversation.kind === 'pullRequest' && thread.conversation.checks?.state === 'FAILURE');

    expect(failing).toHaveLength(1);
  });
});

describe('DeleteRef', () => {
  function livePullRequest(state: MockState) {
    return threadOfKind(state.accounts.mainuser.inbox, 'pullRequest', (pr) => pr.headRef !== null);
  }

  it('should make PullRequestConversation return a null headRef afterwards', async () => {
    const state = createState();
    const { conversation, owner, name } = livePullRequest(state);
    const variables = { owner, name, number: conversation.number };
    const before = await run(state, 'PullRequestConversation', variables);
    const refId = conversation.headRef?.id;

    const mutation = await run(state, 'DeleteRef', { refId });
    const after = await run(state, 'PullRequestConversation', variables);

    expect(before.body.data?.repository.pullRequest).toBeDefined();
    expect(mutation.body.data?.deleteRef).toEqual({ clientMutationId: null });
    expect(after.body.errors).toBeUndefined();
    expect(conversation.headRef).toBeNull();
  });

  it('should bump the state version', async () => {
    const state = createState();
    const { conversation } = livePullRequest(state);
    const before = state.accounts.mainuser.version;

    await run(state, 'DeleteRef', { refId: conversation.headRef?.id });

    expect(state.accounts.mainuser.version).toBe(before + 1);
  });

  it('should change only the inbox of the account that sent it', async () => {
    const state = createState();
    const { conversation } = livePullRequest(state);
    const refId = conversation.headRef?.id;
    const otheruserBefore = structuredClone(state.accounts.otheruser.inbox);
    const otheruserVersion = state.accounts.otheruser.version;

    const fromOtheruser = await run(state, 'DeleteRef', { refId }, { token: 'ghp_otheruser' });
    expect(fromOtheruser.body.errors?.[0]).toMatchObject({ type: 'NOT_FOUND' });
    expect(conversation.headRef).not.toBeNull();

    await run(state, 'DeleteRef', { refId });

    expect(conversation.headRef).toBeNull();
    expect(state.accounts.otheruser.inbox).toEqual(otheruserBefore);
    expect(state.accounts.otheruser.version).toBe(otheruserVersion);
  });

  it('should return NOT_FOUND for an unknown ref', async () => {
    const { body } = await run(createState(), 'DeleteRef', { refId: 'REF_unknown' });

    expect(body.data?.deleteRef).toBeNull();
    expect(body.errors?.[0]).toMatchObject({ type: 'NOT_FOUND', path: ['deleteRef'] });
  });
});

describe('PullRequestHead', () => {
  it('should answer with the head fields of a pull request and no timeline', async () => {
    const state = createState();
    const { conversation, owner, name } = threadOfKind(state.accounts.mainuser.inbox, 'pullRequest', (pr) => pr.headRef !== null);

    const { body } = await run(state, 'PullRequestHead', { owner, name, number: conversation.number });

    expect(body.errors).toBeUndefined();
    expect(body.data?.repository.pullRequest).toEqual({
      url: conversation.htmlUrl,
      state: conversation.state,
      merged: conversation.merged,
      headRefOid: conversation.headRefOid,
      headRef: { id: conversation.headRef?.id, name: conversation.headRef?.name, target: { oid: conversation.headRef?.target.oid }, refUpdateRule: null, rules: { nodes: [] } },
      headRepository: { viewerPermission: 'WRITE', defaultBranchRef: { name: conversation.headRepository.defaultBranchRef.name } },
    });
  });
});

describe('PullRequestConversation with an unreadable cross-reference', () => {
  it('should return a null timeline node with a FORBIDDEN error scoped to its source, between intact rows', async () => {
    const state = createState();
    const { conversation, owner, name } = threadOfKind(state.accounts.mainuser.inbox, 'pullRequest', (pr) => pr.title === 'Conversation: cross-reference from a private repository');

    const { status, body } = await run(state, 'PullRequestConversation', { owner, name, number: conversation.number });

    expect(status).toBe(200);
    expect(body.data?.repository.pullRequest.title).toBe(conversation.title);
    expect(body.data?.repository.pullRequest.timelineItems.nodes).toMatchObject([{ id: 'IC_mock_case_first' }, null, { id: 'IC_mock_case_second' }]);
    expect(body.errors).toHaveLength(1);
    expect(body.errors?.[0]).toMatchObject({ type: 'FORBIDDEN', path: ['repository', 'pullRequest', 'timelineItems', 'nodes', 1, 'source'] });
  });
});

describe('PullRequestConversation headRef', () => {
  it('should return a null headRef while keeping headRefName and headRefOid for a deleted branch', async () => {
    const state = createState();
    const { conversation, owner, name } = threadOfKind(state.accounts.mainuser.inbox, 'pullRequest', (pr) => pr.headRef === null);
    const query = queries.PullRequestConversation.replace('{ title }', '{ headRef { id } headRefName headRefOid }');
    const request = new Request(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'token ghp_mainuser' },
      body: JSON.stringify({ query, variables: { owner, name, number: conversation.number }, operationName: 'PullRequestConversation' }),
    });

    const response = await getResponse(createGraphqlHandlers(state), request);
    const body = (await response?.json()) as GraphqlBody;

    expect(body.data?.repository.pullRequest.headRef).toBeNull();
    expect(body.data?.repository.pullRequest.headRefName).toBe(conversation.headRefName);
    expect(body.data?.repository.pullRequest.headRefOid).toBe(conversation.headRefOid);
  });
});

describe('ActivityBatch', () => {
  it('should answer a mixed batch of an issue, a pull request, and a discussion under their aliases', async () => {
    const state = createState();
    const issue = threadOfKind(state.accounts.mainuser.inbox, 'issue');
    const pullRequest = threadOfKind(state.accounts.mainuser.inbox, 'pullRequest');
    const discussion = threadOfKind(state.accounts.mainuser.inbox, 'discussion');

    const { status, body } = await runBatch(state, [
      { owner: issue.owner, name: issue.name, number: issue.conversation.number, field: 'issueOrPullRequest' },
      { owner: discussion.owner, name: discussion.name, number: discussion.conversation.number, field: 'discussion' },
      { owner: pullRequest.owner, name: pullRequest.name, number: pullRequest.conversation.number, field: 'issueOrPullRequest' },
    ]);

    expect(status).toBe(200);
    expect(body.errors).toBeUndefined();
    expect(body.data?.rateLimit).toMatchObject({ cost: 1 });
    expect(body.data?.t0.issueOrPullRequest).toMatchObject({ __typename: 'Issue', body: issue.conversation.body });
    expect(body.data?.t1.discussion).toMatchObject({ body: discussion.conversation.body, createdAt: discussion.conversation.createdAt });
    expect(body.data?.t2.issueOrPullRequest).toMatchObject({ __typename: 'PullRequest', body: pullRequest.conversation.body });
  });

  it.each(['ActivityBatch', 'StateBatch'])('should return NOT_FOUND under the alias of a missing thread or repository and still answer the rest in %s', async (operation) => {
    const state = createState();
    const issue = threadOfKind(state.accounts.mainuser.inbox, 'issue');

    const { body } = await runBatch(
      state,
      [
        { owner: issue.owner, name: issue.name, number: 999_999, field: 'issueOrPullRequest' },
        { owner: 'nobody', name: 'nothing', number: 1, field: 'discussion' },
        { owner: issue.owner, name: issue.name, number: issue.conversation.number, field: 'issueOrPullRequest' },
      ],
      operation
    );

    expect(body.data?.t0).toEqual({ issueOrPullRequest: null });
    expect(body.data?.t1).toBeNull();
    expect(body.data?.t2.issueOrPullRequest).not.toBeNull();
    expect(body.errors).toEqual([expect.objectContaining({ type: 'NOT_FOUND', path: ['t0', 'issueOrPullRequest'] }), expect.objectContaining({ type: 'NOT_FOUND', path: ['t1'] })]);
  });

  it('should return FORBIDDEN only under the aliases in the forbidden repository', async () => {
    const state = createState();
    state.scenario = 'forbidden-repo';
    const forbiddenName = findForbiddenRepo(state.accounts.mainuser.inbox) ?? '';
    const forbidden = threadOfKind(state.accounts.mainuser.inbox, 'issue');
    const open = state.accounts.mainuser.inbox.threads.find((thread) => thread.conversation.kind === 'discussion' && thread.notification.repository.full_name !== forbiddenName);
    if (!open || open.conversation.kind !== 'discussion') {
      throw new Error('No discussion outside the forbidden repository');
    }

    const { body } = await runBatch(state, [
      { ...split(open.notification.repository.full_name), number: open.conversation.number, field: 'discussion' },
      { ...split(forbiddenName), number: forbidden.conversation.number, field: 'issueOrPullRequest' },
    ]);

    expect(body.data?.t0.discussion).not.toBeNull();
    expect(body.data?.t1).toEqual({ issueOrPullRequest: null });
    expect(body.errors).toEqual([expect.objectContaining({ type: 'FORBIDDEN', path: ['t1', 'issueOrPullRequest'] })]);
  });

  it('should answer RATE_LIMITED for the whole batch in the rate-limited scenario', async () => {
    const state = createState();
    state.scenario = 'rate-limited';
    const issue = threadOfKind(state.accounts.mainuser.inbox, 'issue');

    const { body } = await runBatch(state, [{ owner: issue.owner, name: issue.name, number: issue.conversation.number, field: 'issueOrPullRequest' }]);

    expect(body.errors?.[0]).toMatchObject({ type: 'RATE_LIMITED' });
    expect(body.data).toEqual({ rateLimit: { cost: 1, remaining: 0 } });
  });
});

describe('ActivityBatch issueOrPullRequest', () => {
  async function activity(state: MockState, thread: MockThread) {
    const { owner, name } = split(thread.notification.repository.full_name);
    const conversation = thread.conversation as Extract<MockConversation, { kind: 'issue' | 'pullRequest' }>;
    const { body } = await runBatch(state, [{ owner, name, number: conversation.number, field: 'issueOrPullRequest' }]);
    return body.data?.t0.issueOrPullRequest;
  }

  function find(state: MockState, predicate: (thread: MockThread) => boolean): MockThread {
    const thread = state.accounts.mainuser.inbox.threads.find(predicate);
    if (!thread) {
      throw new Error('No matching thread in the seeded inbox');
    }
    return thread;
  }

  it('should report authorship, state, and the opening post', async () => {
    const state = createState();
    const thread = find(state, (t) => t.notification.reason === 'author' && t.conversation.kind === 'pullRequest' && t.conversation.state === 'MERGED');

    const subject = await activity(state, thread);

    expect(subject).toMatchObject({ __typename: 'PullRequest', viewerDidAuthor: true, state: 'MERGED', body: (thread.conversation as { body: string }).body });
    expect(subject).not.toHaveProperty('stateReason');
  });

  it('should report whether a pull request is a draft', async () => {
    const state = createState();
    const thread = find(state, (t) => t.conversation.kind === 'pullRequest' && t.conversation.isDraft);

    expect(await activity(state, thread)).toMatchObject({ __typename: 'PullRequest', isDraft: true });
  });

  it.each(['COMPLETED', 'NOT_PLANNED', 'DUPLICATE'])('should report a closed issue with state reason %s', async (reason) => {
    const state = createState();
    const thread = find(state, (t) => t.notification.reason === 'author' && t.conversation.kind === 'issue' && t.conversation.stateReason === reason);

    expect(await activity(state, thread)).toMatchObject({ __typename: 'Issue', viewerDidAuthor: true, state: 'CLOSED', stateReason: reason });
  });

  it('should name the user, a team, or both in review requests', async () => {
    const state = createState();
    const reviewersOf = async (thread: MockThread) => {
      const subject = await activity(state, thread);
      return (subject.timelineItems.nodes as { __typename: string; requestedReviewer?: Record<string, string> }[]).filter((node) => node.__typename === 'ReviewRequestedEvent').map((node) => node.requestedReviewer);
    };
    const requested = state.accounts.mainuser.inbox.threads.filter((t) => t.notification.reason === 'review_requested');
    const all = await Promise.all(requested.map(reviewersOf));

    expect(all).toContainEqual([{ __typename: 'User', login: 'mainuser' }]);
    expect(all).toContainEqual([{ __typename: 'Team', combinedSlug: 'mock-org/frontend' }]);
    expect(all).toContainEqual([
      { __typename: 'Team', combinedSlug: 'mock-org/frontend' },
      { __typename: 'User', login: 'mainuser' },
    ]);
    expect(all.every((reviewers) => reviewers.length > 0)).toBe(true);
  });

  it('should list an assignment of the user with its time', async () => {
    const state = createState();
    const thread = find(state, (t) => t.notification.reason === 'assign' && t.conversation.kind === 'issue');

    const nodes = (await activity(state, thread)).timelineItems.nodes as { __typename: string; createdAt: string; assignee?: unknown }[];

    expect(nodes.find((node) => node.__typename === 'AssignedEvent')).toMatchObject({ assignee: { __typename: 'User', login: 'mainuser' }, createdAt: expect.any(String) });
  });

  it('should return at most the last 25 timeline items with the newest last', async () => {
    const state = createState();
    const { thread, conversation } = threadOfKind(state.accounts.mainuser.inbox, 'issue');
    for (let index = 0; index < 30; index += 1) {
      conversation.timeline.push({ type: 'comment', id: `extra-${index}`, author: conversation.author, createdAt: `2026-12-01T00:00:${String(index).padStart(2, '0')}Z`, body: `extra ${index}`, bodyHtml: '' });
    }

    const nodes = (await activity(state, thread)).timelineItems.nodes as { body: string }[];

    expect(nodes).toHaveLength(25);
    expect(nodes.at(-1)?.body).toBe('extra 29');
  });

  it('should give issue and pull request comments urls with numeric suffixes', async () => {
    const state = createState();
    const issue = find(state, (t) => t.conversation.kind === 'issue' && t.conversation.timeline.some((item) => item.type === 'comment'));
    const pullRequest = find(state, (t) => t.conversation.kind === 'pullRequest' && t.conversation.timeline.some((item) => item.type === 'comment'));

    for (const [thread, segment] of [
      [issue, 'issues'],
      [pullRequest, 'pull'],
    ] as const) {
      const { owner, name } = split(thread.notification.repository.full_name);
      const number = (thread.conversation as { number: number }).number;
      const nodes = (await activity(state, thread)).timelineItems.nodes as { __typename: string; url?: string }[];
      const urls = nodes.filter((node) => node.__typename === 'IssueComment').map((node) => node.url);
      expect(urls.length).toBeGreaterThan(0);
      for (const url of urls) {
        expect(url).toMatch(new RegExp(`^https://github\\.com/${owner}/${name}/${segment}/${number}#issuecomment-\\d+$`));
      }
      expect(new Set(urls).size).toBe(urls.length);
    }
  });

  it('should give reviews and review comments pullrequestreview and discussion_r urls', async () => {
    const state = createState();
    const thread = find(state, (t) => t.conversation.kind === 'pullRequest' && t.conversation.timeline.some((item) => item.type === 'review' && item.comments.length > 0));
    const { owner, name } = split(thread.notification.repository.full_name);
    const number = (thread.conversation as { number: number }).number;

    const nodes = (await activity(state, thread)).timelineItems.nodes as { __typename: string; url: string; comments?: { nodes: { url: string }[] } }[];

    const reviews = nodes.filter((node) => node.__typename === 'PullRequestReview');
    const prefix = `^https://github\\.com/${owner}/${name}/pull/${number}#`;
    expect(reviews.length).toBeGreaterThan(0);
    const urls: string[] = [];
    for (const review of reviews) {
      expect(review.url).toMatch(new RegExp(`${prefix}pullrequestreview-\\d+$`));
      urls.push(review.url);
      for (const comment of review.comments?.nodes ?? []) {
        expect(comment.url).toMatch(new RegExp(`${prefix}discussion_r\\d+$`));
        urls.push(comment.url);
      }
    }
    expect(urls.length).toBeGreaterThan(reviews.length);
    expect(new Set(urls).size).toBe(urls.length);
  });

  it('should leave review replies out of the timeline and return each in a review of its own', async () => {
    const state = createState();
    const isReply = (comment: { replyTo?: string }) => comment.replyTo !== undefined;
    const thread = find(state, (t) => t.conversation.kind === 'pullRequest' && t.conversation.timeline.some((item) => item.type === 'review' && item.comments.some(isReply)));
    const timeline = (thread.conversation as { timeline: { type: string; comments?: { id: string; replyTo?: string }[] }[] }).timeline;
    const replyIds = timeline
      .flatMap((item) => (item.type === 'review' ? (item.comments ?? []) : []))
      .filter(isReply)
      .map((comment) => comment.id);

    const subject = await activity(state, thread);

    const timelineIds = (subject.timelineItems.nodes as { comments?: { nodes: { id: string }[] } }[]).flatMap((node) => node.comments?.nodes ?? []).map((comment) => comment.id);
    expect(timelineIds.filter((id) => replyIds.includes(id))).toEqual([]);
    const reviews = subject.reviews.nodes as { state: string; body: string; comments: { nodes: { id: string; replyTo: { id: string } | null }[] } }[];
    const replyReviews = reviews.filter((review) => review.comments.nodes.some((comment) => comment.replyTo !== null));
    expect(replyReviews.length).toBeGreaterThan(0);
    for (const review of replyReviews) {
      expect(review).toMatchObject({ state: 'COMMENTED', body: '' });
      expect(review.comments.nodes).toHaveLength(1);
      expect(replyIds).toContain(review.comments.nodes[0].id);
    }
  });

  it('should report earlier timeline items only when the fixture has more than 25', async () => {
    const state = createState();
    const { thread, conversation } = threadOfKind(state.accounts.mainuser.inbox, 'issue');
    const comment = (index: number) => ({ type: 'comment' as const, id: `extra-${index}`, author: conversation.author, createdAt: '2026-12-01T00:00:00Z', body: 'x', bodyHtml: '' });
    conversation.timeline = Array.from({ length: 25 }, (_, index) => comment(index));

    expect((await activity(state, thread)).timelineItems.pageInfo).toEqual({ hasPreviousPage: false, startCursor: 'before:0' });

    conversation.timeline.push(comment(25));

    expect((await activity(state, thread)).timelineItems.pageInfo).toEqual({ hasPreviousPage: true, startCursor: 'before:1' });
  });

  it('should answer ActivityPages with the items before the cursor, back to the first', async () => {
    const state = createState();
    const { conversation, owner, name } = threadOfKind(state.accounts.mainuser.inbox, 'issue');
    conversation.timeline = Array.from({ length: 80 }, (_, index) => ({ type: 'comment' as const, id: String(index), author: conversation.author, createdAt: '2026-12-01T00:00:00Z', body: 'x', bodyHtml: '' }));
    const page = async (before: string) => {
      const { body } = await runBatch(state, [{ owner, name, number: conversation.number, field: 'issueOrPullRequest', before }], 'ActivityPages');
      const { pageInfo, nodes } = body.data?.t0.issueOrPullRequest.timelineItems as { pageInfo: unknown; nodes: { id: string }[] };
      return { pageInfo, ids: nodes.map((node) => node.id) };
    };

    const second = await page('before:55');
    const first = await page('before:5');

    expect(second.pageInfo).toEqual({ hasPreviousPage: true, startCursor: 'before:5' });
    expect(second.ids).toEqual(Array.from({ length: 50 }, (_, index) => String(index + 5)));
    expect(first).toEqual({ pageInfo: { hasPreviousPage: false, startCursor: 'before:0' }, ids: ['0', '1', '2', '3', '4'] });
  });

  it('should return state events, review states, and the head commit of a pull request', async () => {
    const state = createState();
    const thread = find(state, (t) => t.conversation.kind === 'pullRequest' && t.conversation.timeline.some((item) => item.type === 'event' && item.event === 'merged') && t.conversation.timeline.some((item) => item.type === 'review'));

    const subject = await activity(state, thread);
    const nodes = subject.timelineItems.nodes as { __typename: string; state?: string }[];

    expect(nodes.map((node) => node.__typename)).toEqual(expect.arrayContaining(['PullRequestReview', 'MergedEvent']));
    for (const review of nodes.filter((node) => node.__typename === 'PullRequestReview')) {
      expect(['COMMENTED', 'APPROVED', 'CHANGES_REQUESTED', 'DISMISSED']).toContain(review.state);
    }
    expect(subject.commits.nodes).toEqual([{ commit: { committedDate: expect.any(String), author: { user: { login: expect.any(String) } } } }]);
  });

  it('should leave merge events out of an issue timeline', async () => {
    const state = createState();
    const { thread, conversation } = threadOfKind(state.accounts.mainuser.inbox, 'issue');
    conversation.timeline.push({ type: 'event', id: 'E_merged', event: 'merged', actor: null, createdAt: '2026-12-01T00:00:00Z' }, { type: 'event', id: 'E_closed', event: 'closed', actor: null, createdAt: '2026-12-01T00:00:01Z' });

    const nodes = (await activity(state, thread)).timelineItems.nodes as { __typename: string }[];

    expect(nodes.map((node) => node.__typename)).toContain('ClosedEvent');
    expect(nodes.map((node) => node.__typename)).not.toContain('MergedEvent');
  });
});

describe('ActivityBatch discussion', () => {
  it('should return the last comments with their replies and times', async () => {
    const state = createState();
    const { conversation, owner, name } = threadOfKind(state.accounts.mainuser.inbox, 'discussion', (discussion) => discussion.comments.some((comment) => comment.replies.length > 0));
    const last = conversation.comments.at(-1);

    const { body } = await runBatch(state, [{ owner, name, number: conversation.number, field: 'discussion' }]);

    const discussion = body.data?.t0.discussion;
    expect(discussion.viewerDidAuthor).toBe(conversation.author.login === 'mainuser');
    expect(discussion.createdAt).toBe(conversation.createdAt);
    const node = discussion.comments.nodes.at(-1);
    expect(node).toMatchObject({ body: last?.body, createdAt: last?.createdAt });
    expect(node.replies.nodes.map(({ id, body: replyBody, createdAt }: { id: string; body: string; createdAt: string }) => ({ id, body: replyBody, createdAt }))).toEqual(
      last?.replies.map((reply) => ({ id: reply.id, body: reply.body, createdAt: reply.createdAt }))
    );
  });

  it('should give comments and replies discussioncomment urls with distinct numeric suffixes', async () => {
    const state = createState();
    const { conversation, owner, name } = threadOfKind(state.accounts.mainuser.inbox, 'discussion', (discussion) => discussion.comments.some((comment) => comment.replies.length > 0));

    const { body } = await runBatch(state, [{ owner, name, number: conversation.number, field: 'discussion' }]);

    const comments = body.data?.t0.discussion.comments.nodes as { url: string; replies: { nodes: { url: string }[] } }[];
    const urls = comments.flatMap((comment) => [comment.url, ...comment.replies.nodes.map((reply) => reply.url)]);
    const pattern = new RegExp(`^https://github\\.com/${owner}/${name}/discussions/${conversation.number}#discussioncomment-\\d+$`);
    expect(urls.length).toBeGreaterThan(1);
    for (const url of urls) {
      expect(url).toMatch(pattern);
    }
    expect(new Set(urls).size).toBe(urls.length);
  });

  it('should report no earlier comments when the fixture fits the window and some when it does not', async () => {
    const state = createState();
    const { conversation, owner, name } = threadOfKind(state.accounts.mainuser.inbox, 'discussion');
    const target: BatchTarget[] = [{ owner, name, number: conversation.number, field: 'discussion' }];
    const template = conversation.comments[0] ?? { id: 'seed', author: conversation.author, createdAt: conversation.createdAt, body: 'b', bodyHtml: '', replies: [] };
    conversation.comments = conversation.comments.slice(0, 10);

    expect((await runBatch(state, target)).body.data?.t0.discussion.comments.pageInfo).toEqual({ hasPreviousPage: false, startCursor: 'before:0' });

    conversation.comments = Array.from({ length: 11 }, (_, index) => ({ ...template, id: `extra-${index}`, replies: [] }));

    expect((await runBatch(state, target)).body.data?.t0.discussion.comments.pageInfo).toEqual({ hasPreviousPage: true, startCursor: 'before:1' });
  });
});

/** Every object in a response that has a `__typename` or sits under `nodes`, at any depth. A null node is left out. */
function nodesOf(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.flatMap(nodesOf);
  }
  if (typeof value !== 'object' || value === null) {
    return [];
  }
  const record = value as Record<string, unknown>;
  // A rule node carries only its type, a label only its name, and the head commit only its date and author, which the app never keys on.
  const nested = Object.entries(record)
    .filter(([key]) => key !== 'rules' && key !== 'labels' && key !== 'commits')
    .flatMap(([key, child]) => (key === 'nodes' ? (child as unknown[]).filter((node) => node !== null).flatMap((node) => [node as Record<string, unknown>, ...nodesOf(node)]) : nodesOf(child)));
  return nested;
}

describe('node ids', () => {
  it('should return an id on every node of every activity response', async () => {
    const state = createState();
    const targets = state.accounts.mainuser.inbox.threads.flatMap(({ notification, conversation }): BatchTarget[] => {
      const { owner, name } = split(notification.repository.full_name);
      if (conversation.kind === 'issue' || conversation.kind === 'pullRequest') {
        return [{ owner, name, number: conversation.number, field: 'issueOrPullRequest' }];
      }
      return conversation.kind === 'discussion' ? [{ owner, name, number: conversation.number, field: 'discussion' }] : [];
    });

    const { body } = await runBatch(state, targets);

    const nodes = Object.entries(body.data ?? {})
      .filter(([alias]) => alias.startsWith('t'))
      .flatMap(([, value]) => nodesOf(value));
    expect(nodes.length).toBeGreaterThan(100);
    for (const node of nodes) {
      expect(typeof node.id).toBe('string');
    }
  });

  it('should return the same ids on a second activity response', async () => {
    const state = createState();
    const { owner, name, conversation } = threadOfKind(state.accounts.mainuser.inbox, 'pullRequest', (pullRequest) => pullRequest.timeline.length > 1);
    const target: BatchTarget[] = [{ owner, name, number: conversation.number, field: 'issueOrPullRequest' }];
    const idsOf = async () => nodesOf((await runBatch(state, target)).body.data?.t0).map((node) => node.id);

    expect(await idsOf()).toEqual(await idsOf());
  });

  it('should return an id on every conversation node', async () => {
    const state = createState();
    const runs = state.accounts.mainuser.inbox.threads.flatMap(({ notification, conversation }) => {
      const { owner, name } = split(notification.repository.full_name);
      switch (conversation.kind) {
        case 'issue':
          return [run(state, 'IssueConversation', { owner, name, number: conversation.number })];
        case 'pullRequest':
          return [run(state, 'PullRequestConversation', { owner, name, number: conversation.number })];
        case 'discussion':
          return [run(state, 'DiscussionConversation', { owner, name, number: conversation.number })];
        default:
          return [];
      }
    });

    const nodes = (await Promise.all(runs)).flatMap(({ body }) => nodesOf(body.data));

    expect(nodes.length).toBeGreaterThan(100);
    for (const node of nodes) {
      expect(typeof node.id).toBe('string');
    }
  });
});

describe('conversation events', () => {
  async function conversationNodes(state: MockState, operation: 'IssueConversation' | 'PullRequestConversation', thread: MockThread, query = queries[operation]) {
    const { owner, name } = split(thread.notification.repository.full_name);
    const { number } = thread.conversation as { number: number };
    const { body } = await run(state, operation, { owner, name, number }, { query });
    const field = operation === 'IssueConversation' ? 'issue' : 'pullRequest';
    // An unreadable node comes back null, and the app drops it.
    return (body.data?.repository[field].timelineItems.nodes as (Record<string, unknown> | null)[]).filter((node) => node !== null);
  }

  /** The GraphQL `__typename` of each mock conversation-only type. A type added to `MockConversationOnlyItem` fails to compile until it has an entry, so the test below checks every such type, including one left out of the generator's conversation-only filter. */
  const typenames: Record<MockConversationOnlyItem['type'], string> = {
    commit: 'PullRequestCommit',
    'force-pushed': 'HeadRefForcePushedEvent',
    'ready-for-review': 'ReadyForReviewEvent',
    'converted-to-draft': 'ConvertToDraftEvent',
    connected: 'ConnectedEvent',
    disconnected: 'DisconnectedEvent',
    'cross-referenced': 'CrossReferencedEvent',
    referenced: 'ReferencedEvent',
    'marked-as-duplicate': 'MarkedAsDuplicateEvent',
    'unmarked-as-duplicate': 'UnmarkedAsDuplicateEvent',
    'head-ref-deleted': 'HeadRefDeletedEvent',
    'head-ref-restored': 'HeadRefRestoredEvent',
    locked: 'LockedEvent',
    unlocked: 'UnlockedEvent',
    archived: 'ArchivedEvent',
    unarchived: 'UnarchivedEvent',
    'auto-merge-enabled': 'AutoMergeEnabledEvent',
    'auto-squash-enabled': 'AutoSquashEnabledEvent',
    'auto-rebase-enabled': 'AutoRebaseEnabledEvent',
    'auto-merge-disabled': 'AutoMergeDisabledEvent',
    transferred: 'TransferredEvent',
    pinned: 'PinnedEvent',
    unpinned: 'UnpinnedEvent',
    'added-to-project': 'AddedToProjectV2Event',
    'removed-from-project': 'RemovedFromProjectV2Event',
    'project-status-changed': 'ProjectV2ItemStatusChangedEvent',
    'converted-from-draft': 'ConvertedFromDraftEvent',
    'parent-issue-added': 'ParentIssueAddedEvent',
    'parent-issue-removed': 'ParentIssueRemovedEvent',
    'sub-issue-added': 'SubIssueAddedEvent',
    'sub-issue-removed': 'SubIssueRemovedEvent',
    'issue-type-added': 'IssueTypeAddedEvent',
    'issue-type-removed': 'IssueTypeRemovedEvent',
    'issue-type-changed': 'IssueTypeChangedEvent',
    'issue-field-added': 'IssueFieldAddedEvent',
    'issue-field-changed': 'IssueFieldChangedEvent',
    'issue-field-removed': 'IssueFieldRemovedEvent',
    'blocked-by-added': 'BlockedByAddedEvent',
    'blocked-by-removed': 'BlockedByRemovedEvent',
    'blocking-added': 'BlockingAddedEvent',
    'blocking-removed': 'BlockingRemovedEvent',
    'converted-to-discussion': 'ConvertedToDiscussionEvent',
    'comment-deleted': 'CommentDeletedEvent',
    'user-blocked': 'UserBlockedEvent',
    deployed: 'DeployedEvent',
    'deployment-environment-changed': 'DeploymentEnvironmentChangedEvent',
    'comment-pinned': 'IssueCommentPinnedEvent',
    'comment-unpinned': 'IssueCommentUnpinnedEvent',
    'added-to-merge-queue': 'AddedToMergeQueueEvent',
    'removed-from-merge-queue': 'RemovedFromMergeQueueEvent',
    'added-to-stack': 'AddedToStackEvent',
    'removed-from-stack': 'RemovedFromStackEvent',
    'base-ref-deleted': 'BaseRefDeletedEvent',
    'base-ref-force-pushed': 'BaseRefForcePushedEvent',
    'automatic-base-change-succeeded': 'AutomaticBaseChangeSucceededEvent',
    'automatic-base-change-failed': 'AutomaticBaseChangeFailedEvent',
    labeled: 'LabeledEvent',
    unlabeled: 'UnlabeledEvent',
    milestoned: 'MilestonedEvent',
    demilestoned: 'DemilestonedEvent',
    'renamed-title': 'RenamedTitleEvent',
    'base-ref-changed': 'BaseRefChangedEvent',
    unassigned: 'UnassignedEvent',
    'review-request-removed': 'ReviewRequestRemovedEvent',
    'review-dismissed': 'ReviewDismissedEvent',
  };

  it('should serve every conversation-only item type to the conversation queries with their project part and keep each out of the activity window', async () => {
    const state = createState();
    const threads = state.accounts.mainuser.inbox.threads.filter((t) => t.failure === undefined);
    const pullRequests = threads.filter((t) => t.conversation.kind === 'pullRequest');
    const issues = threads.filter((t) => t.conversation.kind === 'issue');
    const pullRequestQuery = withField('PullRequestConversation', PROJECT_EVENT_PART);
    const issueQuery = withField('IssueConversation', PROJECT_EVENT_PART);
    const conversation = (
      await Promise.all([...pullRequests.map((thread) => conversationNodes(state, 'PullRequestConversation', thread, pullRequestQuery)), ...issues.map((thread) => conversationNodes(state, 'IssueConversation', thread, issueQuery))])
    ).flat();
    const activity = await Promise.all(
      [...pullRequests, ...issues].map(async ({ notification, conversation: thread }) => {
        const { owner, name } = split(notification.repository.full_name);
        const { body } = await runBatch(state, [{ owner, name, number: (thread as { number: number }).number, field: 'issueOrPullRequest' }]);
        return body.data?.t0.issueOrPullRequest.timelineItems.nodes as Record<string, unknown>[];
      })
    );
    const conversationOnly = Object.values(typenames);

    const served = new Set(conversation.map((node) => node.__typename));
    expect(conversationOnly.filter((typename) => !served.has(typename))).toEqual([]);
    expect(activity.flat().filter((node) => conversationOnly.includes(node.__typename as string))).toEqual([]);
    expect(conversation.filter((node) => node.__typename === 'PullRequestReview').map((node) => node.onBehalfOf)).toContainEqual({ nodes: [{ id: 'T_mock-org/frontend', combinedSlug: 'mock-org/frontend' }] });
  });

  it('should serve isMinimized and minimizedReason on every comment, review, and review comment of a pull request', async () => {
    const state = createState();
    const threads = state.accounts.mainuser.inbox.threads.filter((t) => t.conversation.kind === 'pullRequest' && t.failure === undefined);
    const all = (await Promise.all(threads.map((thread) => conversationNodes(state, 'PullRequestConversation', thread)))).flat();
    const reviews = all.filter((node) => node.__typename === 'PullRequestReview');
    const authored = [...all.filter((node) => node.__typename === 'IssueComment'), ...reviews, ...reviews.flatMap((node) => (node.comments as { nodes: Record<string, unknown>[] }).nodes)];

    for (const node of authored) {
      expect(node).toMatchObject({ isMinimized: expect.any(Boolean) });
      expect(node.minimizedReason === null || typeof node.minimizedReason === 'string').toBe(true);
      // GitHub gives a reason only for a minimized comment.
      expect(node.isMinimized || node.minimizedReason === null).toBe(true);
    }
    expect(authored.filter((node) => node.isMinimized && typeof node.minimizedReason === 'string').length).toBeGreaterThan(0);
    expect(authored.filter((node) => node.isMinimized && node.minimizedReason === null).length).toBeGreaterThan(0);
    expect(reviews.filter((node) => node.isMinimized).length).toBeGreaterThan(0);
  });

  it('should serve review requests and assignments of a pull request with an actor, an id, and the reviewer or assignee', async () => {
    const state = createState();
    const threads = state.accounts.mainuser.inbox.threads.filter((t) => t.conversation.kind === 'pullRequest' && t.conversation.timeline.some((item) => item.type === 'review-requested' || item.type === 'assigned'));
    const all = (await Promise.all(threads.map((thread) => conversationNodes(state, 'PullRequestConversation', thread)))).flat();

    const requests = all.filter((node) => node.__typename === 'ReviewRequestedEvent');
    const assignments = all.filter((node) => node.__typename === 'AssignedEvent');
    expect(requests.map((node) => node.requestedReviewer)).toContainEqual({ __typename: 'User', login: 'mainuser' });
    expect(requests.map((node) => node.requestedReviewer)).toContainEqual({ __typename: 'Team', combinedSlug: 'mock-org/frontend' });
    expect(assignments.map((node) => node.assignee)).toContainEqual({ __typename: 'User', login: 'mainuser' });
    for (const node of [...requests, ...assignments]) {
      expect(node).toMatchObject({ id: expect.any(String), createdAt: expect.any(String), actor: { login: expect.any(String) } });
    }
  });

  it('should serve the assignment of an issue and no review request', async () => {
    const state = createState();
    const thread = state.accounts.mainuser.inbox.threads.find((t) => t.notification.reason === 'assign' && t.conversation.kind === 'issue');
    if (!thread) {
      throw new Error('No assigned issue in the seeded inbox');
    }

    const nodes = await conversationNodes(state, 'IssueConversation', thread);

    expect(nodes.map((node) => node.__typename)).toContain('AssignedEvent');
    expect(nodes.map((node) => node.__typename)).not.toContain('ReviewRequestedEvent');
  });

  it.each(['COMPLETED', 'NOT_PLANNED', 'DUPLICATE'] as const)('should serve stateReason %s on the Issue and on its ClosedEvent', async (reason) => {
    const state = createState();
    const thread = state.accounts.mainuser.inbox.threads.find((t) => t.conversation.kind === 'issue' && t.conversation.state === 'CLOSED' && t.conversation.stateReason === reason);
    if (!thread) {
      throw new Error(`No issue closed as ${reason} in the seeded inbox`);
    }
    const { owner, name } = split(thread.notification.repository.full_name);
    const { number } = thread.conversation as { number: number };

    const { body } = await run(state, 'IssueConversation', { owner, name, number });

    const issue = body.data?.repository.issue;
    const closed = (issue.timelineItems.nodes as Record<string, unknown>[]).filter((node) => node.__typename === 'ClosedEvent');
    expect(issue.stateReason).toBe(reason);
    expect(closed.at(-1)).toMatchObject({ stateReason: reason });
  });

  it('should serve COMPLETED on the ClosedEvent before a reopen and no stateReason on other events', async () => {
    const state = createState();
    const thread = state.accounts.mainuser.inbox.threads.find((t) => t.conversation.kind === 'issue' && t.conversation.stateReason === 'REOPENED');
    if (!thread) {
      throw new Error('No reopened issue in the seeded inbox');
    }

    const nodes = await conversationNodes(state, 'IssueConversation', thread);

    expect(nodes.find((node) => node.__typename === 'ClosedEvent')).toMatchObject({ stateReason: 'COMPLETED' });
    for (const node of nodes.filter((candidate) => candidate.__typename !== 'ClosedEvent')) {
      expect(node).not.toHaveProperty('stateReason');
    }
  });

  it('should serve a merged pull request a MergedEvent and a same-time ClosedEvent with COMPLETED', async () => {
    const state = createState();
    const thread = state.accounts.mainuser.inbox.threads.find((t) => t.conversation.kind === 'pullRequest' && t.conversation.merged);
    if (!thread) {
      throw new Error('No merged pull request in the seeded inbox');
    }

    const nodes = await conversationNodes(state, 'PullRequestConversation', thread);

    const merged = nodes.find((node) => node.__typename === 'MergedEvent');
    const closed = nodes.find((node) => node.__typename === 'ClosedEvent');
    expect(merged).toBeDefined();
    expect(closed).toMatchObject({ stateReason: 'COMPLETED', createdAt: merged?.createdAt });
    expect(nodes.indexOf(closed as Record<string, unknown>)).toBeGreaterThan(nodes.indexOf(merged as Record<string, unknown>));
  });

  it('should give the conversation the ids the activity check stores for the same events', async () => {
    const state = createState();
    const thread = state.accounts.mainuser.inbox.threads.find((t) => t.notification.reason === 'review_requested' && t.conversation.kind === 'pullRequest');
    if (!thread) {
      throw new Error('No review request thread in the seeded inbox');
    }
    const { owner, name } = split(thread.notification.repository.full_name);
    const { number } = thread.conversation as { number: number };

    const conversationIds = (await conversationNodes(state, 'PullRequestConversation', thread)).filter((node) => node.__typename === 'ReviewRequestedEvent').map((node) => node.id);
    const { body } = await runBatch(state, [{ owner, name, number, field: 'issueOrPullRequest' }]);
    const activityIds = (body.data?.t0.issueOrPullRequest.timelineItems.nodes as Record<string, unknown>[]).filter((node) => node.__typename === 'ReviewRequestedEvent').map((node) => node.id);

    expect(conversationIds.length).toBeGreaterThan(0);
    expect(conversationIds).toEqual(activityIds);
  });
});

describe('timeline pagination', () => {
  function stuffTimeline(state: MockState, total: number) {
    const target = threadOfKind(state.accounts.mainuser.inbox, 'issue');
    const template = {
      type: 'comment' as const,
      author: { login: 'someone', avatarUrl: 'https://example.test/a.png' },
      createdAt: '2026-11-16T00:00:00Z',
      body: 'x',
      bodyHtml: '<p>x</p>',
    };
    target.conversation.timeline = Array.from({ length: total }, (_, index) => ({ ...template, id: `C${index}` }));
    return target;
  }

  async function page(state: MockState, target: ReturnType<typeof stuffTimeline>, after: string | null) {
    const query =
      'query IssueConversation($owner: String!, $name: String!, $number: Int!, $after: String) { repository(owner: $owner, name: $name) { issue(number: $number) { timelineItems(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { __typename } } } } }';
    const request = new Request(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'token ghp_mainuser' },
      body: JSON.stringify({ query, variables: { owner: target.owner, name: target.name, number: target.conversation.number, after }, operationName: 'IssueConversation' }),
    });
    const response = await getResponse(createGraphqlHandlers(state), request);
    const body = (await response?.json()) as GraphqlBody;
    return body.data?.repository.issue.timelineItems as { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: unknown[] };
  }

  it('should walk 250 items in pages of 100 using opaque cursors', async () => {
    const state = createState();
    const target = stuffTimeline(state, 250);

    const first = await page(state, target, null);
    const second = await page(state, target, first.pageInfo.endCursor);
    const third = await page(state, target, second.pageInfo.endCursor);

    expect([first.nodes.length, second.nodes.length, third.nodes.length]).toEqual([PAGE_SIZE, PAGE_SIZE, 50]);
    expect([first.pageInfo.hasNextPage, second.pageInfo.hasNextPage, third.pageInfo.hasNextPage]).toEqual([true, true, false]);
    expect(first.pageInfo.endCursor).not.toBe(second.pageInfo.endCursor);
  });

  it('should return empty nodes and a null endCursor for an empty timeline', async () => {
    const state = createState();
    const target = stuffTimeline(state, 0);

    const result = await page(state, target, null);

    expect(result).toEqual({ pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] });
  });
});

describe('rateLimit', () => {
  it('should include rateLimit only when the query requests it', async () => {
    const state = createState();
    const issue = threadOfKind(state.accounts.mainuser.inbox, 'issue');
    const variables = { owner: issue.owner, name: issue.name, number: issue.conversation.number };

    const requested = await run(state, 'IssueConversation', variables);
    const mutation = await run(state, 'DeleteRef', { refId: 'REF_unknown' });

    expect(requested.body.data?.rateLimit).toMatchObject({ cost: 1 });
    expect(requested.body.data?.rateLimit.remaining).toBeGreaterThan(0);
    expect(mutation.body.data).not.toHaveProperty('rateLimit');
  });
});

describe('auth and scenarios', () => {
  function issueVariables(state: MockState) {
    const issue = threadOfKind(state.accounts.mainuser.inbox, 'issue');
    return { owner: issue.owner, name: issue.name, number: issue.conversation.number };
  }

  it('should answer 401 Bad credentials for a missing Authorization header', async () => {
    const state = createState();

    const { status, body } = await run(state, 'IssueConversation', issueVariables(state), { token: null });

    expect(status).toBe(401);
    expect(body).toEqual({ message: 'Bad credentials' });
  });

  it('should answer 401 to an issued OAuth token once it expires, and accept an unknown one', async () => {
    const state = createState();
    state.oauth.accessTokens.set('gho_1_mainuser', state.now().getTime() - 1);

    const expired = await run(state, 'IssueConversation', issueVariables(state), { token: 'gho_1_mainuser' });
    const unknown = await run(state, 'IssueConversation', issueVariables(state), { token: 'gho_mainuser' });

    expect(expired.status).toBe(401);
    expect(unknown.status).toBe(200);
  });

  it.each([
    ['auth-revoked', 401],
    ['server-error', 500],
  ] as [Scenario, number][])('should answer HTTP %s status in the %s scenario', async (scenario, status) => {
    const state = createState();
    state.scenario = scenario;

    const response = await run(state, 'IssueConversation', issueVariables(state));

    expect(response.status).toBe(status);
  });

  it('should answer a RATE_LIMITED error with zero remaining in the rate-limited scenario', async () => {
    const state = createState();
    state.scenario = 'rate-limited';

    const { status, body } = await run(state, 'IssueConversation', issueVariables(state));

    expect(status).toBe(200);
    expect(body.errors?.[0]).toMatchObject({ type: 'RATE_LIMITED' });
    expect(body.data?.rateLimit.remaining).toBe(0);
  });

  it('should wait the slow delay and then answer in the slow scenario', async () => {
    const state = createState();
    state.scenario = 'slow';
    const waits: number[] = [];

    const { status } = await run(state, 'IssueConversation', issueVariables(state), {
      sleep: async (ms) => {
        waits.push(ms);
      },
    });

    expect(waits).toEqual([SLOW_DELAY_MS]);
    expect(status).toBe(200);
  });

  it('should ignore scenarios that do not affect GraphQL', async () => {
    const state = createState();
    state.scenario = 'empty';

    const { status, body } = await run(state, 'IssueConversation', issueVariables(state));

    expect(status).toBe(200);
    expect(body.errors).toBeUndefined();
  });
});

describe('mock-case threads', () => {
  type Kind = 'serverError' | 'rateLimited' | 'forbidden' | 'notFound' | 'restricted' | 'branchProtected' | 'httpError';
  type FailingOperation = 'IssueConversation' | 'PullRequestConversation' | 'DiscussionConversation' | 'CommitConversation' | 'PullRequestChecks' | 'IssueDetails' | 'DeleteRef';

  const cases: [title: string, operation: FailingOperation, kind: Kind][] = [
    ['Conversation: server error', 'IssueConversation', 'serverError'],
    ['Conversation: rate limit', 'IssueConversation', 'rateLimited'],
    ['Conversation: access denied', 'IssueConversation', 'forbidden'],
    ['Conversation: not found', 'IssueConversation', 'notFound'],
    ["Conversation: org hasn't approved", 'IssueConversation', 'restricted'],
    ['Conversation: pull request not found', 'PullRequestConversation', 'notFound'],
    ['Conversation: discussion not found', 'DiscussionConversation', 'notFound'],
    ['Conversation: commit not found', 'CommitConversation', 'notFound'],
    ['PR checks: server error', 'PullRequestChecks', 'serverError'],
    ['PR checks: rate limit', 'PullRequestChecks', 'rateLimited'],
    ['PR checks: access denied', 'PullRequestChecks', 'forbidden'],
    ['PR checks: not found', 'PullRequestChecks', 'notFound'],
    ["PR checks: org hasn't approved", 'PullRequestChecks', 'restricted'],
    ['Details: server error', 'IssueDetails', 'serverError'],
    ['Delete branch: server error', 'DeleteRef', 'serverError'],
    ['Delete branch: rate limit', 'DeleteRef', 'rateLimited'],
    ['Delete branch: branch protection', 'DeleteRef', 'branchProtected'],
    ['Delete branch: access denied', 'DeleteRef', 'forbidden'],
    ['Delete branch: branch already deleted', 'DeleteRef', 'notFound'],
    ["Delete branch: org hasn't approved", 'DeleteRef', 'restricted'],
    ['Delete branch: other HTTP error', 'DeleteRef', 'httpError'],
  ];

  const paths: Record<FailingOperation, string[]> = {
    IssueConversation: ['repository', 'issue'],
    PullRequestConversation: ['repository', 'pullRequest'],
    DiscussionConversation: ['repository', 'discussion'],
    CommitConversation: ['repository', 'object'],
    PullRequestChecks: ['repository', 'pullRequest'],
    IssueDetails: ['repository', 'issue'],
    DeleteRef: ['deleteRef'],
  };

  function mockCase(state: MockState, title: string) {
    const thread = state.accounts.mainuser.inbox.threads.find((candidate) => candidate.notification.subject.title === title);
    if (!thread) {
      throw new Error(`No mock case titled ${title}`);
    }
    return { thread, conversation: thread.conversation, ...split(thread.notification.repository.full_name) };
  }

  function pullRequestOf(state: MockState, title: string) {
    const found = mockCase(state, title);
    if (found.conversation.kind !== 'pullRequest') {
      throw new Error(`${title} is not a pull request`);
    }
    return { ...found, conversation: found.conversation };
  }

  /** The Delete branch rules the app checks on a fresh `PullRequestHead` answer before it deletes. */
  function deletable(pullRequest: { headRefOid: string; headRef: { name: string; target: { oid: string } } | null; headRepository: { defaultBranchRef: { name: string } } }): boolean {
    return pullRequest.headRef !== null && pullRequest.headRef.target.oid === pullRequest.headRefOid && pullRequest.headRef.name !== pullRequest.headRepository.defaultBranchRef.name;
  }

  /** The response the app maps to each failure kind: GitHub's shape for that failure, with the failed field null. */
  function plannedResponse(kind: Kind, path: string[]): { status: number; body: unknown } {
    const nullAt = path.reduceRight<unknown>((inner, key) => ({ [key]: inner }), null) as Record<string, unknown>;
    const failed = (error: Record<string, unknown>) => ({ status: 200, body: { data: expect.objectContaining(nullAt), errors: [{ path, ...error }] } });
    switch (kind) {
      case 'serverError':
        return { status: 500, body: { message: 'Server Error' } };
      case 'rateLimited':
        return { status: 200, body: { data: null, errors: [{ type: 'RATE_LIMITED', message: 'API rate limit exceeded' }] } };
      case 'forbidden':
        return failed({ type: 'FORBIDDEN', message: 'Resource not accessible by personal access token' });
      case 'notFound':
        return failed({ type: 'NOT_FOUND', message: expect.any(String) });
      case 'restricted':
        return failed({ type: 'FORBIDDEN', message: expect.stringContaining('the `mock-org` organization has enabled OAuth App access restrictions') });
      case 'httpError':
        return { status: 422, body: { message: 'Validation Failed' } };
      case 'branchProtected':
        return failed({ message: 'Cannot delete this branch: it is protected by a branch protection rule.' });
    }
  }

  function variablesFor(operation: FailingOperation, { conversation, owner, name }: ReturnType<typeof mockCase>) {
    switch (conversation.kind) {
      case 'pullRequest':
        return operation === 'DeleteRef' ? { refId: conversation.headRef?.id } : { owner, name, number: conversation.number };
      case 'commit':
        return { owner, name, oid: conversation.oid };
      case 'issue':
      case 'discussion':
        return { owner, name, number: conversation.number };
      default:
        throw new Error(`No GraphQL request for a ${conversation.kind} case`);
    }
  }

  it.each(cases)('should fail %s with its planned response', async (title, operation, kind) => {
    const state = createState();

    const response = await run(state, operation, variablesFor(operation, mockCase(state, title)));

    expect(response).toEqual(plannedResponse(kind, paths[operation]));
  });

  // The app's activity check covers issues, pull requests, and discussions; a commit has none.
  const activityCases = cases.flatMap(([title, operation]) => (operation === 'CommitConversation' ? [] : [[title, operation === 'DiscussionConversation' ? 'discussion' : 'issueOrPullRequest'] as const]));

  it.each(activityCases)('should answer the activity check of %s', async (title, field) => {
    const state = createState();
    const { conversation, owner, name } = mockCase(state, title);
    const number = 'number' in conversation ? conversation.number : null;

    const { body } = await runBatch(state, [{ owner, name, number: Number(number), field }]);

    expect(body.errors).toBeUndefined();
    expect(body.data?.t0[field]).not.toBeNull();
  });

  it('should load the conversation of the details failure case', async () => {
    const state = createState();

    const { body } = await run(state, 'IssueConversation', variablesFor('IssueConversation', mockCase(state, 'Details: server error')));

    expect(body.errors).toBeUndefined();
    expect(body.data?.repository.issue).not.toBeNull();
  });

  it('should find the discussion case by its title, as the app does before it asks for the conversation', async () => {
    const state = createState();
    const { conversation, owner, name } = mockCase(state, 'Conversation: discussion not found');

    const { body } = await run(state, 'FindDiscussion', { query: `repo:${owner}/${name} in:title "Conversation: discussion not found"` });

    expect(body.data?.search.nodes).toEqual([expect.objectContaining({ number: 'number' in conversation ? conversation.number : null, title: 'Conversation: discussion not found' })]);
  });

  const otherQueries: Partial<Record<FailingOperation, string>> = { PullRequestConversation: 'PullRequestChecks', PullRequestChecks: 'PullRequestConversation', DeleteRef: 'PullRequestChecks' };
  const pullRequestCases = cases.flatMap(([title, operation]) => {
    const other = otherQueries[operation];
    return other === undefined ? [] : [[title, other] as const];
  });

  it.each(pullRequestCases)('should answer the other pull request query of %s (%s)', async (title, query) => {
    const state = createState();
    const { conversation, owner, name } = pullRequestOf(state, title);

    const { body } = await run(state, query, { owner, name, number: conversation.number });

    expect(body.errors).toBeUndefined();
    expect(body.data?.repository.pullRequest).not.toBeNull();
  });

  it('should require a check on the open stack case through its bottom pull request alone, with no check reported for it', async () => {
    type BaseRef = { rules: { nodes: { parameters: { requiredStatusChecks: { context: string }[] } }[] } };
    type Answer = {
      baseRef: BaseRef;
      stack: { entries: { nodes: { position: number; pullRequest: { baseRef: BaseRef } }[] } };
      statusCheckRollup: { contexts: { nodes: { name?: string; context?: string }[] } };
    };
    const requiredBy = (baseRef: BaseRef | undefined) => baseRef?.rules.nodes.flatMap((rule) => rule.parameters.requiredStatusChecks.map((check) => check.context)) ?? [];
    const state = createState();
    const { conversation, owner, name } = pullRequestOf(state, 'Stack: middle of an open stack');

    const { body } = await run(state, 'PullRequestChecks', { owner, name, number: conversation.number });

    const { baseRef, stack, statusCheckRollup } = body.data?.repository.pullRequest as Answer;
    const required = requiredBy(stack.entries.nodes.find((entry) => entry.position === 1)?.pullRequest.baseRef);
    const covered = [...requiredBy(baseRef), ...statusCheckRollup.contexts.nodes.map((node) => node.name ?? node.context)];
    expect(required.length).toBeGreaterThan(0);
    expect(required.filter((context) => covered.includes(context))).toEqual([]);
  });

  it('should keep the head branch of a Delete branch case after its failure, so it can be retried', async () => {
    const state = createState();
    const { conversation } = mockCase(state, 'Delete branch: branch protection');
    const refId = conversation.kind === 'pullRequest' ? conversation.headRef?.id : null;
    const version = state.accounts.mainuser.version;

    await run(state, 'DeleteRef', { refId });
    const retry = await run(state, 'DeleteRef', { refId });

    expect(retry.body.errors?.[0].message).toBe('Cannot delete this branch: it is protected by a branch protection rule.');
    expect(conversation.kind === 'pullRequest' && conversation.headRef?.id).toBe(refId);
    expect(state.accounts.mainuser.version).toBe(version);
  });

  it('should delete the branch of a deletable case, so a bulk run can work through them', async () => {
    const state = createState();
    const { conversation } = mockCase(state, 'Delete branch: merged pull request 1');
    const refId = conversation.kind === 'pullRequest' ? conversation.headRef?.id : null;

    const { body } = await run(state, 'DeleteRef', { refId });

    expect(body.errors).toBeUndefined();
    expect(conversation.kind === 'pullRequest' && conversation.headRef).toBeNull();
  });

  describe('refresh cases', () => {
    const refreshCases: [title: string, kind: Kind][] = [
      ['Refresh: server error', 'serverError'],
      ['Refresh: rate limit', 'rateLimited'],
      ['Refresh: access denied', 'forbidden'],
      ['Refresh: not found', 'notFound'],
      ["Refresh: org hasn't approved", 'restricted'],
    ];

    /** The app's inbox sync: page 1 of the `all=true` listing. */
    async function listNotifications(state: MockState): Promise<{ id: string; unread: boolean }[]> {
      const request = new Request(`${BASE_URL}/notifications?all=true&per_page=50`, { headers: { authorization: 'token ghp_mainuser' } });
      const response = await getResponse(createRestHandlers(state), request, { baseUrl: BASE_URL });
      if (!response) {
        throw new Error('No handler matched GET /notifications');
      }
      return (await response.json()) as { id: string; unread: boolean }[];
    }

    it.each(refreshCases)('should answer %s until a listing shows its new activity, then fail with its planned response', async (title, kind) => {
      const state = createState();
      const found = mockCase(state, title);
      const variables = variablesFor('IssueConversation', found);
      const version = state.accounts.mainuser.version;

      const first = await run(state, 'IssueConversation', variables);
      const beforeListing = await run(state, 'IssueConversation', variables);
      const listing = await listNotifications(state);
      const later = await run(state, 'IssueConversation', variables);

      for (const answer of [first, beforeListing]) {
        expect(answer.status).toBe(200);
        expect(answer.body.errors).toBeUndefined();
        expect(answer.body.data?.repository.issue.title).toBe(title);
      }
      expect(state.accounts.mainuser.version).toBeGreaterThan(version);
      expect(listing[0]).toMatchObject({ id: found.thread.notification.id, unread: false });
      expect(later).toEqual(plannedResponse(kind, paths.IssueConversation));
    });

    it('should answer a refresh case again after a reset', async () => {
      const state = createState();
      const variables = variablesFor('IssueConversation', mockCase(state, 'Refresh: server error'));
      await run(state, 'IssueConversation', variables);
      await listNotifications(state);

      state.reset();
      const { status, body } = await run(state, 'IssueConversation', variables);

      expect(status).toBe(200);
      expect(body.errors).toBeUndefined();
    });
  });

  describe('branch change cases', () => {
    interface PullRequestAnswer {
      headRefOid: string;
      headRef: { id: string; name: string; target: { oid: string } } | null;
      headRepository: { defaultBranchRef: { name: string } };
    }

    const changeCases: [title: string, changed: (answer: PullRequestAnswer) => boolean][] = [
      ['Delete branch: new commits after merge', (answer) => answer.headRef?.target.oid !== answer.headRefOid],
      ['Delete branch: became the default branch', (answer) => answer.headRepository.defaultBranchRef.name === answer.headRef?.name],
    ];

    function stateAt(clock: { ms: number }): MockState {
      return createMockState({ seed: 1, threadCount: 200, now: () => new Date(clock.ms) });
    }

    it.each(changeCases)('should show %s deletable to its first requests and changed after the grace period', async (title, changed) => {
      const clock = { ms: Date.parse('2026-11-16T12:00:00Z') };
      const state = stateAt(clock);
      const { conversation, owner, name } = pullRequestOf(state, title);
      const variables = { owner, name, number: conversation.number };

      const first = await run(state, 'PullRequestConversation', variables);
      const duplicate = await run(state, 'PullRequestConversation', variables);
      clock.ms += FIRST_ANSWER_GRACE_MS;
      const later = await run(state, 'PullRequestHead', variables);

      const answers = [first, duplicate, later].map(({ body }) => body.data?.repository.pullRequest as PullRequestAnswer);
      expect(answers.map(deletable)).toEqual([true, true, false]);
      expect(changed(answers[2])).toBe(true);
    });

    it.each(changeCases)('should keep the branch of %s when DeleteRef reaches it', async (title) => {
      const state = stateAt({ ms: Date.parse('2026-11-16T12:00:00Z') });
      const { conversation } = pullRequestOf(state, title);
      const refId = conversation.headRef?.id;

      const { body } = await run(state, 'DeleteRef', { refId });

      expect(body.data?.deleteRef).toBeNull();
      expect(body.errors).toEqual([{ path: ['deleteRef'], message: expect.stringContaining('should have refused') }]);
      expect(conversation.headRef?.id).toBe(refId);
    });
  });
});

describe('forbidden-repo scenario', () => {
  it('should lock the same repository whether or not the inbox holds the mock cases', () => {
    const options = { seed: 1, threadCount: 200, login: 'mainuser', userId: 1001 };

    expect(findForbiddenRepo(generateInbox({ ...options, mockCases: true }))).toBe(findForbiddenRepo(generateInbox(options)));
  });

  it('should answer FORBIDDEN for that repository', async () => {
    const state = createState();
    state.scenario = 'forbidden-repo';
    const forbiddenName = findForbiddenRepo(state.accounts.mainuser.inbox) ?? '';
    const forbiddenRepo = state.accounts.mainuser.inbox.repos.find((repo) => repo.full_name === forbiddenName);
    const issue = threadOfKind(state.accounts.mainuser.inbox, 'issue');
    if (forbiddenRepo) {
      issue.thread.notification.repository = forbiddenRepo;
    }

    const { status, body } = await run(state, 'IssueConversation', { ...split(forbiddenName), number: issue.conversation.number });

    expect(status).toBe(200);
    expect(body.data?.repository.issue).toBeNull();
    expect(body.errors?.[0]).toMatchObject({ type: 'FORBIDDEN', path: ['repository', 'issue'] });
  });

  it('should keep answering normally for other repositories', async () => {
    const state = createState();
    state.scenario = 'forbidden-repo';
    const forbiddenName = findForbiddenRepo(state.accounts.mainuser.inbox);
    const { conversation, owner, name } = threadOfKind(state.accounts.mainuser.inbox, 'issue');
    const publicIssue = state.accounts.mainuser.inbox.threads.find((thread) => thread.conversation.kind === 'issue' && thread.notification.repository.full_name !== forbiddenName);
    const target = publicIssue ? { ...split(publicIssue.notification.repository.full_name), number: (publicIssue.conversation as typeof conversation).number } : { owner, name, number: conversation.number };

    const { body } = await run(state, 'IssueConversation', target);

    expect(body.errors).toBeUndefined();
    expect(body.data?.repository.issue).not.toBeNull();
  });
});

describe('StateBatch', () => {
  const runState = (state: MockState, targets: BatchTarget[]) => runBatch(state, targets, 'StateBatch');

  it('should answer authorship and state with no timeline under each alias', async () => {
    const state = createState();
    const issue = threadOfKind(state.accounts.mainuser.inbox, 'issue');
    const pullRequest = threadOfKind(state.accounts.mainuser.inbox, 'pullRequest', (conversation) => conversation.headRef !== null);
    const discussion = threadOfKind(state.accounts.mainuser.inbox, 'discussion');

    const { status, body } = await runState(state, [
      { owner: issue.owner, name: issue.name, number: issue.conversation.number, field: 'issueOrPullRequest' },
      { owner: discussion.owner, name: discussion.name, number: discussion.conversation.number, field: 'discussion' },
      { owner: pullRequest.owner, name: pullRequest.name, number: pullRequest.conversation.number, field: 'issueOrPullRequest' },
    ]);

    expect(status).toBe(200);
    expect(body.errors).toBeUndefined();
    expect(body.data?.rateLimit).toMatchObject({ cost: 1 });
    const issueNode = body.data?.t0.issueOrPullRequest as Record<string, unknown>;
    expect(issueNode).toMatchObject({ __typename: 'Issue', viewerDidAuthor: expect.any(Boolean), state: issue.conversation.state });
    expect(issueNode).toHaveProperty('stateReason');
    expect(issueNode).not.toHaveProperty('timelineItems');
    expect(body.data?.t1.discussion).toEqual({
      viewerDidAuthor: expect.any(Boolean),
      author: { __typename: 'User', login: discussion.conversation.author.login, avatarUrl: discussion.conversation.author.avatarUrl },
      authorAssociation: expect.any(String),
    });
    expect(body.data?.t2.issueOrPullRequest).toEqual({
      __typename: 'PullRequest',
      viewerDidAuthor: expect.any(Boolean),
      author: { __typename: pullRequest.conversation.author.isBot ? 'Bot' : 'User', login: pullRequest.conversation.author.login, avatarUrl: pullRequest.conversation.author.avatarUrl },
      authorAssociation: expect.any(String),
      baseRepository: { viewerPermission: expect.any(String) },
      state: pullRequest.conversation.state,
      labels: { nodes: expect.any(Array) },
      isDraft: expect.any(Boolean),
      headRefOid: pullRequest.conversation.headRefOid,
      headRef: expect.anything(),
      headRepository: { viewerPermission: 'WRITE', defaultBranchRef: { name: pullRequest.conversation.headRepository.defaultBranchRef.name } },
    });
  });
});

describe('labels in batch queries', () => {
  const change = (type: 'labeled' | 'unlabeled', label: string) => ({ type, id: `LE_${type}_${label}`, actor: 'octocat', label, createdAt: '2026-11-16T06:00:00Z' });

  it.each([
    ['ActivityBatch', 'issue'],
    ['ActivityBatch', 'pullRequest'],
    ['StateBatch', 'issue'],
    ['StateBatch', 'pullRequest'],
  ] as const)('should answer in %s with the labels still on the %s', async (operation, kind) => {
    const state = createState();
    const { conversation, owner, name } = threadOfKind(state.accounts.mainuser.inbox, kind);
    conversation.timeline = [change('labeled', 'bug'), change('labeled', 'stale'), change('unlabeled', 'bug')];

    const { body } = await runBatch(state, [{ owner, name, number: conversation.number, field: 'issueOrPullRequest' }], operation);

    expect(body.data?.t0.issueOrPullRequest).toMatchObject({ labels: { nodes: [{ name: 'stale' }] } });
  });

  it('should label a dependency bot pull request with dependencies', async () => {
    const state = createState();
    const { conversation, owner, name } = threadOfKind(state.accounts.mainuser.inbox, 'pullRequest', ({ author }) => author.login === 'dependabot');

    const { body } = await runBatch(state, [{ owner, name, number: conversation.number, field: 'issueOrPullRequest' }]);

    expect(body.data?.t0.issueOrPullRequest).toMatchObject({ labels: { nodes: [{ name: 'dependencies' }] } });
  });
});

describe('CheckStatusBatch', () => {
  it('should report the same check state for each pull request as PullRequestChecks', async () => {
    const state = createState();
    const targets = state.accounts.mainuser.inbox.threads.flatMap(({ notification, conversation }) =>
      conversation.kind === 'pullRequest' && conversation.state === 'OPEN' && !notification.subject.title.startsWith('PR checks:')
        ? [{ ...split(notification.repository.full_name), number: conversation.number, field: 'issueOrPullRequest' as const }]
        : []
    );

    const { body } = await runBatch(state, targets, 'CheckStatusBatch');

    expect(body.errors).toBeUndefined();
    for (const [index, { owner, name, number }] of targets.entries()) {
      const checks = await run(state, 'PullRequestChecks', { owner, name, number });
      const rollup = checks.body.data?.repository.pullRequest.statusCheckRollup;
      expect(body.data?.[`t${index}`].issueOrPullRequest.commits.nodes[0].commit.statusCheckRollup).toEqual(rollup === null ? null : { state: rollup.state });
    }
  });
});

describe('BranchBatch', () => {
  it('should answer each pull request with its head branch, or null once it is deleted', async () => {
    const state = createState();
    const first = threadOfKind(state.accounts.mainuser.inbox, 'pullRequest', (conversation) => conversation.headRef !== null);
    const second = threadOfKind(state.accounts.mainuser.inbox, 'pullRequest', (conversation) => conversation.headRef !== null && conversation !== first.conversation);
    second.conversation.headRef = null;
    const target = ({ owner, name, conversation }: typeof first) => ({ owner, name, number: conversation.number, field: 'issueOrPullRequest' as const });

    const { status, body } = await runBatch(state, [target(first), target(second)], 'BranchBatch');

    expect(status).toBe(200);
    expect(body.errors).toBeUndefined();
    const { headRef } = first.conversation;
    expect(body.data?.t0.issueOrPullRequest).toEqual({
      __typename: 'PullRequest',
      headRefOid: first.conversation.headRefOid,
      headRef: { id: headRef?.id, name: headRef?.name, target: { oid: headRef?.target.oid }, refUpdateRule: null, rules: { nodes: [] } },
      headRepository: { viewerPermission: 'WRITE', defaultBranchRef: { name: first.conversation.headRepository.defaultBranchRef.name } },
    });
    expect(body.data?.t1.issueOrPullRequest).toMatchObject({ __typename: 'PullRequest', headRef: null });
  });

  it('should report a protection rule on the branch of a protected pull request', async () => {
    const state = createState();
    const found = (title: string) => {
      const thread = state.accounts.mainuser.inbox.threads.find(({ notification }) => notification.subject.title === title);
      if (thread?.conversation.kind !== 'pullRequest') {
        throw new Error(`${title} is not a pull request`);
      }
      return { ...split(thread.notification.repository.full_name), conversation: thread.conversation };
    };
    const classic = found('Delete branch: protected by a branch protection rule');
    const ruleset = found('Delete branch: protected by a ruleset');

    const { body } = await runBatch(
      state,
      [classic, ruleset].map(({ owner, name, conversation }) => ({ owner, name, number: conversation.number, field: 'issueOrPullRequest' as const })),
      'BranchBatch'
    );

    expect(body.data?.t0.issueOrPullRequest).toMatchObject({ headRef: { refUpdateRule: { allowsDeletions: false }, rules: { nodes: [] } } });
    expect(body.data?.t1.issueOrPullRequest).toMatchObject({ headRef: { refUpdateRule: null, rules: { nodes: [{ type: 'NON_FAST_FORWARD' }, { type: 'DELETION' }] } } });
  });
});
