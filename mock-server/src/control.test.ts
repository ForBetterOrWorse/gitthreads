import { CI_ONLY_BRANCH, CI_PULL_REQUEST_BRANCH, pullRequestsOf, type MockThread } from './data/generate-inbox';
import { startMockServer, type RunningMockServer } from './server';

const running: RunningMockServer[] = [];

async function start(): Promise<RunningMockServer> {
  const instance = await startMockServer({ port: 0, seed: 5, threadCount: 120 });
  running.push(instance);
  return instance;
}

afterEach(async () => {
  await Promise.all(running.splice(0).map((instance) => instance.close()));
});

const auth = { authorization: 'Bearer ghp_mainuser' };

interface ListedThread {
  id: string;
  unread: boolean;
  updated_at: string;
  reason: string;
}

/** The id of the thread a tick created or changed in `mainuser`'s inbox. */
async function threadIdOf(response: Response): Promise<string> {
  const { threads } = (await response.json()) as { threads: Record<string, string> };
  return threads.mainuser;
}

function post(url: string, path: string, body?: unknown) {
  return fetch(`${url}${path}`, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) });
}

async function listAll(url: string): Promise<ListedThread[]> {
  const listed: ListedThread[] = [];
  for (let page = 1; ; page += 1) {
    const response = await fetch(`${url}/notifications?all=true&per_page=50&page=${page}`, { headers: auth });
    listed.push(...((await response.json()) as ListedThread[]));
    if (!response.headers.get('link')?.includes('rel="next"')) {
      return listed;
    }
  }
}

function findThread({ state }: RunningMockServer, id: string): MockThread {
  const thread = state.accounts.mainuser.inbox.threads.find((candidate) => candidate.notification.id === id);
  if (!thread) {
    throw new Error(`No thread ${id}`);
  }
  return thread;
}

async function latestCommentBody(instance: RunningMockServer, id: string): Promise<string | undefined> {
  const { url } = instance;
  const { notification, conversation } = findThread(instance, id);
  const [owner, name] = notification.repository.full_name.split('/');
  if (conversation.kind === 'discussion') {
    const body = await graphql(url, 'ActivityBatch', 'query ActivityBatch($o0: String!, $n0: String!, $k0: Int!) { t0: repository(owner: $o0, name: $n0) { discussion(number: $k0) { comments { nodes { body } } } } }', {
      o0: owner,
      n0: name,
      k0: conversation.number,
    });
    return body.data.t0.discussion.comments.nodes.at(-1)?.body;
  }
  if (conversation.kind === 'issue' || conversation.kind === 'pullRequest') {
    const body = await graphql(url, 'ActivityBatch', 'query ActivityBatch($o0: String!, $n0: String!, $k0: Int!) { t0: repository(owner: $o0, name: $n0) { issueOrPullRequest(number: $k0) { timelineItems { nodes { body } } } } }', {
      o0: owner,
      n0: name,
      k0: conversation.number,
    });
    const nodes = body.data.t0.issueOrPullRequest.timelineItems.nodes as { __typename: string; body: string }[];
    return nodes.filter((node) => node.__typename === 'IssueComment').at(-1)?.body;
  }
  return undefined;
}

async function graphql(url: string, operationName: string, query: string, variables: Record<string, unknown>) {
  const response = await fetch(`${url}/graphql`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ query, variables, operationName }) });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (await response.json()) as { data: Record<string, any> };
}

describe('POST /__mock/tick', () => {
  it.each([
    ['new', ['subscribed']],
    ['new-pr', ['subscribed']],
    ['mention', ['mention']],
    ['team-mention', ['team_mention']],
    ['comment-without-mention', ['mention', 'team_mention']],
    ['approval', ['approval_requested']],
  ] as const)('should make a %s tick the newest unread thread', async (kind, reasons) => {
    const { url } = await start();
    const before = await listAll(url);
    const newest = before.reduce((max, thread) => (thread.updated_at > max ? thread.updated_at : max), '');

    const response = await post(url, '/__mock/tick', { kind, account: 'mainuser' });
    const body = (await response.clone().json()) as { kind: string };
    const threadId = await threadIdOf(response);
    const after = await listAll(url);

    expect(response.status).toBe(200);
    expect(body.kind).toBe(kind);
    expect(after[0].id).toBe(threadId);
    expect(after[0].unread).toBe(true);
    expect(after[0].updated_at > newest).toBe(true);
    expect(reasons).toContain(after[0].reason);
  });

  it.each([
    ['mention', '@mainuser'],
    ['team-mention', '@mock-org/'],
  ])('should serve a %s comment containing the mention over GraphQL', async (kind, mention) => {
    const instance = await start();

    const response = await post(instance.url, '/__mock/tick', { kind, account: 'mainuser' });
    const threadId = await threadIdOf(response);

    expect(await latestCommentBody(instance, threadId)).toContain(mention);
    expect(findThread(instance, threadId).latestCommentBody).toContain(mention);
  });

  it.each([
    ['new', 'issue'],
    ['new-pr', 'pullRequest'],
  ])('should make a %s tick open a %s with nothing but labels after its post', async (kind, conversationKind) => {
    const instance = await start();

    const response = await post(instance.url, '/__mock/tick', { kind, account: 'mainuser' });
    const threadId = await threadIdOf(response);
    const { notification, conversation, latestCommentBody } = findThread(instance, threadId);

    expect(conversation.kind).toBe(conversationKind);
    expect('timeline' in conversation && conversation.timeline.every(({ type }) => type === 'labeled')).toBe(true);
    expect('createdAt' in conversation && conversation.createdAt).toBe(notification.updated_at);
    expect(notification.subject.latest_comment_url).toBe(notification.subject.url);
    expect(latestCommentBody).toBeNull();
  });

  it('should move latest_comment_url from the subject to the new comment when a tick comments on a just-opened thread', async () => {
    const instance = await start();
    const opened = instance.state.accounts.mainuser.inbox.threads.filter(({ notification }) => notification.reason === 'mention' && notification.subject.url !== null && notification.subject.latest_comment_url === notification.subject.url);
    instance.state.accounts.mainuser.inbox.threads = opened.slice(0, 1);

    const response = await post(instance.url, '/__mock/tick', { kind: 'mention', account: 'mainuser' });
    const threadId = await threadIdOf(response);

    expect(opened.length).toBeGreaterThan(0);
    expect(threadId).toBe(opened[0].notification.id);
    expect(findThread(instance, threadId).notification.subject.latest_comment_url).toMatch(/\/issues\/comments\/\d+$/);
  });

  it('should remove the mention with comment-without-mention', async () => {
    const instance = await start();

    const response = await post(instance.url, '/__mock/tick', { kind: 'comment-without-mention', account: 'mainuser' });
    const threadId = await threadIdOf(response);
    const body = await latestCommentBody(instance, threadId);

    expect(body).toBeTruthy();
    expect(body).not.toContain('@mainuser');
    expect(body).not.toContain('@mock-org/');
    expect(findThread(instance, threadId).latestCommentBody).toBe(body);
  });

  it('should add a comment to the thread a new tick opened with comment', async () => {
    const instance = await start();
    const opened = await threadIdOf(await post(instance.url, '/__mock/tick', { kind: 'new', account: 'mainuser' }));

    const response = await post(instance.url, '/__mock/tick', { kind: 'comment', account: 'mainuser' });
    const threadId = await threadIdOf(response);

    const after = await listAll(instance.url);

    expect(threadId).toBe(opened);
    expect(after[0].id).toBe(opened);
    expect(after[0].unread).toBe(true);
    expect(await latestCommentBody(instance, threadId)).toBeTruthy();
  });

  it('should give each new thread a unique id', async () => {
    const { url } = await start();

    const ids = await Promise.all(
      ['new', 'new', 'approval'].map(async (kind) => {
        const response = await post(url, '/__mock/tick', { kind, account: 'mainuser' });
        return threadIdOf(response);
      })
    );

    expect(new Set(ids).size).toBe(3);
  });

  it('should bring back a thread marked done when it gets new activity', async () => {
    const instance = await start();
    const { url, state } = instance;
    for (const { notification } of state.accounts.mainuser.inbox.threads) {
      if (notification.reason === 'mention') {
        await fetch(`${url}/notifications/threads/${notification.id}`, { method: 'DELETE', headers: auth });
      }
    }

    const response = await post(url, '/__mock/tick', { kind: 'mention', account: 'mainuser' });
    const threadId = await threadIdOf(response);
    const listed = await listAll(url);
    const doneListing: { id: string }[] = await (await fetch(`${url}/notifications?all=true&is_done=true&per_page=50`, { headers: auth })).json();

    expect(listed[0].id).toBe(threadId);
    expect(doneListing.some((thread) => thread.id === threadId)).toBe(false);
  });

  it('should change only the named account', async () => {
    const { url, state } = await start();
    const otheruserBefore = structuredClone(state.accounts.otheruser.inbox);
    const otheruserVersion = state.accounts.otheruser.version;

    const response = await post(url, '/__mock/tick', { kind: 'new', account: 'mainuser' });

    expect(Object.keys(((await response.json()) as { threads: object }).threads)).toEqual(['mainuser']);
    expect(state.accounts.otheruser.inbox).toEqual(otheruserBefore);
    expect(state.accounts.otheruser.version).toBe(otheruserVersion);
  });

  it('should change every account but emptyuser when none is named', async () => {
    const { url, state } = await start();
    const counts = { mainuser: state.accounts.mainuser.inbox.threads.length, otheruser: state.accounts.otheruser.inbox.threads.length };

    const response = await post(url, '/__mock/tick', { kind: 'new' });

    expect(Object.keys(((await response.json()) as { threads: object }).threads)).toEqual(['mainuser', 'otheruser']);
    expect(state.accounts.mainuser.inbox.threads).toHaveLength(counts.mainuser + 1);
    expect(state.accounts.otheruser.inbox.threads).toHaveLength(counts.otheruser + 1);
    expect(state.accounts.emptyuser.inbox.threads).toEqual([]);
  });

  it.each(['new', 'new-pr', 'mention', 'team-mention', 'approval'])('should give emptyuser its first thread on a %s tick that names it', async (kind) => {
    const { url, state } = await start();

    const response = await post(url, '/__mock/tick', { kind, account: 'emptyuser' });

    expect(response.status).toBe(200);
    expect(state.accounts.emptyuser.inbox.threads).toHaveLength(1);
  });

  it('should close the newest open issue someone else opened, other than a mention thread, with a closed event', async () => {
    const instance = await start();
    const { threads, user } = instance.state.accounts.mainuser.inbox;
    const expected = threads
      .filter(
        ({ conversation, notification }) =>
          conversation.kind === 'issue' &&
          conversation.state === 'OPEN' &&
          conversation.author.login !== user.login &&
          notification.repository.full_name !== 'mock-org/mock-cases' &&
          notification.reason !== 'mention' &&
          notification.reason !== 'team_mention'
      )
      .sort((a, b) => a.notification.updated_at.localeCompare(b.notification.updated_at))
      .at(-1);
    const before = await listAll(instance.url);
    const newest = before.reduce((max, thread) => (thread.updated_at > max ? thread.updated_at : max), '');

    const response = await post(instance.url, '/__mock/tick', { kind: 'close-issue', account: 'mainuser' });
    const threadId = await threadIdOf(response);
    const { conversation, notification } = findThread(instance, threadId);

    expect(expected).toBeDefined();
    expect(threadId).toBe(expected?.notification.id);
    expect(conversation.kind === 'issue' && conversation.state).toBe('CLOSED');
    expect(conversation.kind === 'issue' && conversation.timeline.at(-1)).toMatchObject({ type: 'event', event: 'closed' });
    expect(notification.updated_at > newest).toBe(true);
  });

  it('should answer 409 for a close-issue tick when no open issue qualifies', async () => {
    const instance = await start();

    const response = await post(instance.url, '/__mock/tick', { kind: 'close-issue', account: 'emptyuser' });

    expect(response.status).toBe(409);
  });

  it('should add only a label to the newest issue or pull request, with no comment', async () => {
    const instance = await start();
    const response = await post(instance.url, '/__mock/tick', { kind: 'label', account: 'mainuser' });
    const { conversation, notification } = findThread(instance, await threadIdOf(response));

    expect(response.status).toBe(200);
    expect(notification.unread).toBe(true);
    expect('timeline' in conversation && conversation.timeline.at(-1)).toMatchObject({ type: 'labeled' });
  });

  it.each([
    ['push', false],
    ['own-push', true],
  ] as const)('should move a pull request head to a new commit with the %s tick', async (kind, byUser) => {
    const instance = await start();
    const { user } = instance.state.accounts.mainuser.inbox;

    const response = await post(instance.url, '/__mock/tick', { kind, account: 'mainuser' });
    const { conversation } = findThread(instance, await threadIdOf(response));
    const last = conversation.kind === 'pullRequest' ? conversation.timeline.at(-1) : undefined;

    expect(conversation.kind).toBe('pullRequest');
    expect(last).toMatchObject({ type: 'commit' });
    expect(last?.type === 'commit' && last.author?.login === user.login).toBe(byUser);
    expect(conversation.kind === 'pullRequest' && conversation.headRef?.target.oid).toBe(conversation.kind === 'pullRequest' ? conversation.headRefOid : undefined);
  });

  it('should request a review from a team, not the user, with a team-review-request tick', async () => {
    const instance = await start();
    const response = await post(instance.url, '/__mock/tick', { kind: 'team-review-request', account: 'mainuser' });
    const { conversation } = findThread(instance, await threadIdOf(response));

    expect(conversation.kind === 'pullRequest' && conversation.timeline.at(-1)).toMatchObject({ type: 'review-requested', reviewer: { kind: 'team' } });
  });

  it.each(['label', 'push', 'own-push', 'team-review-request', 'draft'])('should answer 409 for a %s tick when nothing qualifies', async (kind) => {
    const instance = await start();

    const response = await post(instance.url, '/__mock/tick', { kind, account: 'emptyuser' });

    expect(response.status).toBe(409);
  });

  it.each([{ kind: 'bogus' }, { kind: 'new', account: 'nobody' }, {}, null])('should answer 400 for the body %j', async (body) => {
    const { url } = await start();

    const response = await post(url, '/__mock/tick', body ?? undefined);

    expect(response.status).toBe(400);
  });
});

describe('POST /__mock/scenario', () => {
  it('should set the scenario for later requests', async () => {
    const { url, state } = await start();

    const response = await post(url, '/__mock/scenario', { name: 'server-error' });
    const notifications = await fetch(`${url}/notifications`, { headers: auth });

    expect(response.status).toBe(200);
    expect(state.scenario).toBe('server-error');
    expect(notifications.status).toBe(500);
  });

  it('should reject an unknown scenario and keep the current one', async () => {
    const { url, state } = await start();

    const response = await post(url, '/__mock/scenario', { name: 'bogus' });

    expect(response.status).toBe(400);
    expect(state.scenario).toBe('none');
  });
});

describe('POST /__mock/device-flow', () => {
  it('should set an outcome that issues no token', async () => {
    const { url, state } = await start();

    const response = await post(url, '/__mock/device-flow', { outcome: 'deny' });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ outcome: 'deny', account: null });
    expect(state.deviceOutcome).toBe('deny');
    expect(state.deviceAccount).toBeNull();
  });

  it.each(['mainuser', 'otheruser'])('should set an approving outcome for the account %s', async (account) => {
    const { url, state } = await start();

    const response = await post(url, '/__mock/device-flow', { outcome: 'approve', account });

    expect(response.status).toBe(200);
    expect(state.deviceOutcome).toBe('approve');
    expect(state.deviceAccount).toBe(account);
  });

  it.each([
    ['an unknown outcome', { outcome: 'bogus' }],
    ['no outcome', {}],
    ['an approving outcome with no account', { outcome: 'approve' }],
    ['an approving outcome with an unknown account', { outcome: 'approve', account: 'nobody' }],
    ['an outcome that issues no token, with an account', { outcome: 'deny', account: 'mainuser' }],
  ])('should answer 400 for %s and keep the current outcome', async (_label, body) => {
    const { url, state } = await start();

    const response = await post(url, '/__mock/device-flow', body);

    expect(response.status).toBe(400);
    expect(state.deviceOutcome).toBe('hold');
    expect(state.deviceAccount).toBeNull();
  });

  it('should restore the default outcome on reset', async () => {
    const { url, state } = await start();
    await post(url, '/__mock/device-flow', { outcome: 'approve', account: 'otheruser' });

    await post(url, '/__mock/reset');

    expect(state.deviceOutcome).toBe('hold');
    expect(state.deviceAccount).toBeNull();
  });
});

describe('POST /__mock/oauth-lifetime', () => {
  it('should set the lifetime of access tokens issued from now on', async () => {
    const { url, state } = await start();

    const response = await post(url, '/__mock/oauth-lifetime', { seconds: 120 });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ accessTokenLifetime: 120 });
    expect(state.oauth.accessTokenLifetime).toBe(120);
  });

  it.each([[{ seconds: 0 }], [{ seconds: 1.5 }], [{ seconds: '60' }], [{}]])('should answer 400 for %j', async (body) => {
    const { url, state } = await start();

    const response = await post(url, '/__mock/oauth-lifetime', body);

    expect(response.status).toBe(400);
    expect(state.oauth.accessTokenLifetime).toBe(28_800);
  });

  it('should restore the 8-hour default on reset and keep issued tokens', async () => {
    const { url, state } = await start();
    state.oauth.accessTokens.set('gho_1_mainuser', Date.now() + 60_000);
    await post(url, '/__mock/oauth-lifetime', { seconds: 60 });

    await post(url, '/__mock/reset');

    expect(state.oauth.accessTokenLifetime).toBe(28_800);
    expect(state.oauth.accessTokens.has('gho_1_mainuser')).toBe(true);
  });
});

describe('POST /__mock/oauth-expire', () => {
  it('should make every issued access token get 401 and leave other tokens alone', async () => {
    const { url, state } = await start();
    state.oauth.accessTokens.set('gho_1_mainuser', Date.now() + 60_000);
    const user = (token: string) => fetch(`${url}/user`, { headers: { authorization: `Bearer ${token}` } });
    expect((await user('gho_1_mainuser')).status).toBe(200);

    const response = await post(url, '/__mock/oauth-expire');

    expect(await response.json()).toEqual({ expired: 1 });
    expect((await user('gho_1_mainuser')).status).toBe(401);
    expect((await user('gho_mainuser')).status).toBe(200);
  });
});

describe('checks tick', () => {
  it('should change a pull request check status and leave the notifications listing as it was', async () => {
    const instance = await start();
    const listing = () => fetch(`${instance.url}/notifications?all=true&per_page=50`, { headers: auth });
    const before = await listing();
    const listed = await before.json();
    const tick = () => post(instance.url, '/__mock/tick', { kind: 'checks', account: 'mainuser' });

    const threadId = await threadIdOf(await tick());
    const stateOf = () => {
      const { conversation } = findThread(instance, threadId);
      return conversation.kind === 'pullRequest' ? (conversation.checks?.state ?? null) : undefined;
    };
    const states = [stateOf()];
    for (let i = 0; i < 3; i += 1) {
      await tick();
      states.push(stateOf());
    }
    const after = await listing();

    // Four ticks on one pull request visit every status once.
    expect(new Set(states)).toEqual(new Set(['SUCCESS', 'FAILURE', 'PENDING', null]));
    expect(after.headers.get('etag')).toBe(before.headers.get('etag'));
    expect(await after.json()).toEqual(listed);
  });
});

describe('draft tick', () => {
  it('should turn an open pull request into a draft and back, and leave the notifications listing as it was', async () => {
    const instance = await start();
    const listing = () => fetch(`${instance.url}/notifications?all=true&per_page=50`, { headers: auth });
    const before = await listing();
    const listed = await before.json();
    const tick = async () => {
      const { conversation } = findThread(instance, await threadIdOf(await post(instance.url, '/__mock/tick', { kind: 'draft', account: 'mainuser' })));
      return conversation.kind === 'pullRequest' && conversation.isDraft;
    };

    const first = await tick();
    const second = await tick();
    const after = await listing();

    expect(second).toBe(!first);
    expect(after.headers.get('etag')).toBe(before.headers.get('etag'));
    expect(await after.json()).toEqual(listed);
  });
});

describe('CI ticks', () => {
  function pullRequestOn({ state }: RunningMockServer, branch: string) {
    const found = pullRequestsOf(state.accounts.mainuser.inbox).find(({ conversation }) => conversation.headRefName === branch);
    if (!found) {
      throw new Error(`No pull request on ${branch}`);
    }
    const [owner, name] = found.repository.full_name.split('/');
    return { owner, name, number: found.conversation.number };
  }

  /** What the API says about the pull request on `branch`. */
  async function read(instance: RunningMockServer, branch: string) {
    const query = 'query PullRequestHead($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { merged } } }';
    const variables = pullRequestOn(instance, branch);
    const head = (await graphql(instance.url, 'PullRequestHead', query, variables)).data.repository.pullRequest;
    const checks = (await graphql(instance.url, 'PullRequestChecks', query.replace('PullRequestHead', 'PullRequestChecks'), variables)).data.repository.pullRequest;
    return { merged: head.merged, headRef: head.headRef, headRefOid: head.headRefOid, updatedAt: checks.updatedAt, checks: checks.statusCheckRollup?.state };
  }

  const tick = (instance: RunningMockServer, kind: string) => post(instance.url, '/__mock/tick', { kind, account: 'mainuser' });

  async function listing(url: string) {
    const response = await fetch(`${url}/notifications?all=true&per_page=50`, { headers: auth });
    return { etag: response.headers.get('etag'), body: (await response.json()) as ListedThread[] };
  }

  /** The newest notification after a run tick, and the runs that the app's title match accepts for it. */
  async function notifiedRuns(instance: RunningMockServer) {
    const [notification] = (await listAll(instance.url)) as (ListedThread & { subject: { title: string }; repository: { full_name: string } })[];
    const [, workflow, outcome, branch] = /^(.+) workflow run (succeeded|failed) for (.+) branch$/.exec(notification.subject.title) ?? [];
    const response = await fetch(`${instance.url}/repos/${notification.repository.full_name}/actions/runs?branch=${branch}&status=completed`, { headers: auth });
    const { workflow_runs } = (await response.json()) as { workflow_runs: { id: number; name: string; conclusion: string; event: string; run_attempt: number; head_sha: string; updated_at: string; triggering_actor: { login: string } }[] };
    const notifiedMs = Date.parse(notification.updated_at);
    const runs = workflow_runs.filter(
      (run) =>
        run.name === workflow &&
        run.conclusion === (outcome === 'failed' ? 'failure' : 'success') &&
        run.event === 'pull_request' &&
        run.run_attempt === 1 &&
        run.triggering_actor.login === 'mainuser' &&
        Date.parse(run.updated_at) >= notifiedMs - 2 * 60_000 &&
        Date.parse(run.updated_at) <= notifiedMs + 60_000
    );
    return { notification, workflow, outcome, branch, runs };
  }

  it('should list a CI notification but no pull request notification for the branch with only a CI one', async () => {
    const instance = await start();
    const { owner, name, number } = pullRequestOn(instance, CI_ONLY_BRANCH);
    const listed = JSON.stringify(await listAll(instance.url));

    expect(listed).toContain(` for ${CI_ONLY_BRANCH} branch`);
    expect(listed).not.toContain(`/repos/${owner}/${name}/pulls/${number}"`);
  });

  it('should answer ci-failed with a failing pull request and a run of its head commit that matches the new unread notification', async () => {
    const instance = await start();
    await tick(instance, 'ci-passed');

    await tick(instance, 'ci-failed');
    const { notification, outcome, branch, runs } = await notifiedRuns(instance);
    const { headRefOid, checks } = await read(instance, CI_PULL_REQUEST_BRANCH);

    expect(notification.unread).toBe(true);
    expect([outcome, branch]).toEqual(['failed', CI_PULL_REQUEST_BRANCH]);
    expect(runs.map((run) => run.head_sha)).toEqual([headRefOid]);
    expect(checks).toBe('FAILURE');
    const jobs = await fetch(`${instance.url}/repos/mainuser/notes/actions/runs/${runs[0].id}/attempts/1/jobs`, { headers: auth });
    expect(((await jobs.json()) as { total_count: number }).total_count).toBeGreaterThan(0);
  });

  it('should keep runs on the head commit after two quick ci-failed ticks, and after the branch is merged and deleted', async () => {
    const instance = await start();
    const { headRefOid } = await read(instance, CI_PULL_REQUEST_BRANCH);

    await tick(instance, 'ci-failed');
    await tick(instance, 'ci-failed');
    await tick(instance, 'own-merge');
    await tick(instance, 'ci-succeeded');
    const succeeded = await notifiedRuns(instance);
    await tick(instance, 'ci-failed');
    const failed = await notifiedRuns(instance);

    expect(succeeded.outcome).toBe('succeeded');
    expect(failed.runs.length).toBeGreaterThan(1);
    expect(new Set([...succeeded.runs, ...failed.runs].map((run) => run.head_sha))).toEqual(new Set([headRefOid]));
  });

  it('should leave the checks alone on ci-succeeded', async () => {
    const instance = await start();
    await tick(instance, 'ci-passed');

    await tick(instance, 'ci-succeeded');

    expect((await read(instance, CI_PULL_REQUEST_BRANCH)).checks).toBe('SUCCESS');
  });

  it.each([
    ['ci-passed', CI_PULL_REQUEST_BRANCH, { checks: 'SUCCESS', merged: false }],
    ['ci-merged', CI_ONLY_BRANCH, { merged: true, headRef: expect.objectContaining({}) }],
    ['own-merge', CI_PULL_REQUEST_BRANCH, { merged: true, headRef: null }],
  ] as const)('should change the pull request on %s and leave the notifications listing as it was', async (kind, branch, expected) => {
    const instance = await start();
    const before = await listing(instance.url);
    const { updatedAt } = await read(instance, branch);

    const response = await tick(instance, kind);
    const after = await read(instance, branch);

    expect(response.status).toBe(200);
    expect(after).toMatchObject(expected);
    // Only a merge moves the pull request's own update time.
    expect(after.updatedAt > updatedAt).toBe(expected.merged);
    expect(await listing(instance.url)).toEqual(before);
  });

  it('should leave no pull request waiting after workflows-approved, and leave the notifications ETag as it was', async () => {
    const instance = await start();
    const waiting = async () => {
      const { data } = await graphql(instance.url, 'WorkflowWaits', 'query WorkflowWaits { viewer { pullRequests { nodes { number } } } }', {});
      const nodes = data.viewer.pullRequests.nodes as { commits: { nodes: { commit: { checkSuites: { nodes: unknown[] } } }[] } }[];
      return nodes.filter((node) => node.commits.nodes[0].commit.checkSuites.nodes.length > 0).length;
    };
    const { etag } = await listing(instance.url);
    expect(await waiting()).toBe(2);

    const response = await tick(instance, 'workflows-approved');

    expect(response.status).toBe(200);
    expect(await waiting()).toBe(0);
    expect((await listing(instance.url)).etag).toBe(etag);
  });

  it.each(['ci-merged', 'own-merge', 'workflows-approved'])('should answer a second %s with a conflict', async (kind) => {
    const instance = await start();
    await tick(instance, kind);

    expect((await tick(instance, kind)).status).toBe(409);
  });

  it("should move a pull request's updatedAt when a tick updates its notification", async () => {
    const instance = await start();
    const threadId = await threadIdOf(await tick(instance, 'new-pr'));
    const { conversation, notification } = findThread(instance, threadId);
    if (conversation.kind !== 'pullRequest') {
      throw new Error('new-pr opened no pull request');
    }
    conversation.updatedAt = '2000-01-01T00:00:00Z';

    await tick(instance, 'comment');

    expect(conversation.updatedAt).toBe(findThread(instance, threadId).notification.updated_at);
    expect(conversation.updatedAt > notification.updated_at).toBe(true);
  });
});

describe('POST /__mock/reset', () => {
  it('should restore the original inbox, bring back done threads, and clear the scenario', async () => {
    const { url } = await start();
    const original = await listAll(url);
    await post(url, '/__mock/tick', { kind: 'new', account: 'mainuser' });
    await fetch(`${url}/notifications/threads/${original[0].id}`, { method: 'DELETE', headers: auth });
    await post(url, '/__mock/scenario', { name: 'server-error' });

    const response = await post(url, '/__mock/reset');
    const restored = await listAll(url);

    expect(response.status).toBe(200);
    expect(restored).toEqual(original);
  });
});
