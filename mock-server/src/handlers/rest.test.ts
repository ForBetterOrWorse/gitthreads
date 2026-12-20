import { getResponse } from 'msw';
import { ERROR_CASE_CI_BRANCH, ERROR_CASES_REPO } from '../data/generate-inbox';
import { createMockState, type MockState, type Scenario } from '../mock-state';
import { createRestHandlers } from './rest';

const ORIGIN = 'http://127.0.0.1:4010';
const NOW = Date.parse('2026-11-16T12:00:00Z');

interface CallOptions {
  method?: string;
  token?: string | null;
  headers?: Record<string, string>;
  body?: unknown;
}

function setup(threadCount = 120, teams?: string[]) {
  const state = createMockState({ seed: 7, threadCount, teams, now: () => new Date(NOW) });
  const handlers = createRestHandlers(state);
  const call = async (path: string, { method = 'GET', token = 'ghp_mainuser', headers = {}, body }: CallOptions = {}) => {
    const init: RequestInit = { method, headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) } };
    if (body !== undefined) {
      init.body = JSON.stringify(body);
    }
    const response = await getResponse(handlers, new Request(`${ORIGIN}${path}`, init), { baseUrl: ORIGIN });
    if (!response) {
      throw new Error(`No handler matched ${method} ${path}`);
    }
    return response;
  };
  return { state, call };
}

function firstUnreadId(state: MockState): string {
  const thread = state.accounts.mainuser.inbox.threads.find((candidate) => candidate.notification.unread);
  if (!thread) {
    throw new Error('Inbox has no unread thread');
  }
  return thread.notification.id;
}

function firstRelease(state: MockState) {
  for (const { conversation, notification } of state.accounts.mainuser.inbox.threads) {
    if (conversation.kind === 'release') {
      return { conversation, fullName: notification.repository.full_name };
    }
  }
  throw new Error('Inbox has no release');
}

function nextPath(link: string | null): string | null {
  const match = link ? /<([^>]+)>; rel="next"/.exec(link) : null;
  return match ? match[1].slice(ORIGIN.length) : null;
}

describe('authentication', () => {
  it.each([
    ['no header', null],
    ['ghp_invalid', 'ghp_invalid'],
    ['a token with no known prefix', 'asdsadsad'],
  ])('should reject a request with %s on every endpoint', async (_label, token) => {
    const { state, call } = setup(20);
    const id = firstUnreadId(state);
    const release = firstRelease(state);
    const paths: [string, string][] = [
      ['GET', '/user'],
      ['GET', '/user/teams'],
      ['GET', '/notifications'],
      ['PATCH', `/notifications/threads/${id}`],
      ['DELETE', `/notifications/threads/${id}`],
      ['PUT', `/notifications/threads/${id}/subscription`],
      ['GET', `/repos/${release.fullName}/releases/${release.conversation.id}`],
      ['GET', `/repos/${release.fullName}/actions/runs`],
      ['GET', `/repos/${release.fullName}/pulls`],
      ['GET', `/repos/${release.fullName}/actions/runs/1/attempts/1/jobs`],
    ];

    for (const [method, path] of paths) {
      const response = await call(path, { method, token });
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ message: 'Bad credentials' });
    }
  });

  it('should accept the token scheme', async () => {
    const { call } = setup(10);
    const response = await call('/user', { token: null, headers: { authorization: 'token ghp_mainuser' } });

    expect(response.status).toBe(200);
  });
});

describe('accounts', () => {
  it.each([
    ['ghp_mainuser', 'mainuser'],
    ['ghp_otheruser', 'otheruser'],
    ['gho_7_otheruser', 'otheruser'],
    ['github_pat_mainuser', 'mainuser'],
    ['ghp_emptyuser', 'emptyuser'],
  ])('should sign %s in as %s', async (token, login) => {
    const { call } = setup(10);

    expect(await (await call('/user', { token })).json()).toMatchObject({ login });
  });

  it.each(['ghp_mock', 'ghp_no_expiry', 'ghp_nobody', 'ghp_mainuser_', 'ghp_mainuser_mock'])('should refuse the token %s, which names no account, with 401', async (token) => {
    const { call } = setup(10);

    expect((await call('/user', { token })).status).toBe(401);
  });

  it('should answer each account with its own inbox', async () => {
    const { state, call } = setup(10);
    const titles = async (token: string) => {
      const pages = await Promise.all([1, 2].map(async (page) => (await (await call(`/notifications?all=true&page=${page}`, { token })).json()) as { subject: { title: string } }[]));
      return pages
        .flat()
        .map((thread) => thread.subject.title)
        .sort();
    };
    const expected = (account: 'mainuser' | 'otheruser') => state.accounts[account].inbox.threads.map((thread) => thread.notification.subject.title).sort();

    expect(await titles('ghp_mainuser')).toEqual(expected('mainuser'));
    expect(await titles('ghp_otheruser')).toEqual(expected('otheruser'));
    expect(expected('mainuser')).not.toEqual(expected('otheruser'));
    expect(await titles('ghp_emptyuser')).toEqual([]);
  });

  it('should leave the other account unchanged when one marks a thread read and then deletes it', async () => {
    const { state, call } = setup(60);
    const otheruserBefore = structuredClone(state.accounts.otheruser.inbox);
    const otheruserVersion = state.accounts.otheruser.version;
    const id = firstUnreadId(state);

    expect((await call(`/notifications/threads/${id}`, { method: 'PATCH', token: 'ghp_mainuser' })).status).toBe(205);
    expect((await call(`/notifications/threads/${id}`, { method: 'DELETE', token: 'ghp_mainuser' })).status).toBe(204);

    expect(state.accounts.otheruser.inbox).toEqual(otheruserBefore);
    expect(state.accounts.otheruser.version).toBe(otheruserVersion);
    const mainuserDone: { id: string }[] = await (await call('/notifications?all=true&is_done=true', { token: 'ghp_mainuser' })).json();
    expect(mainuserDone.map((thread) => thread.id)).toEqual([id]);
  });
});

describe('GET /user', () => {
  it.each([
    ['ghp_mainuser', 'notifications, read:org, repo', '2027-01-15 12:00:00 UTC'],
    ['ghp_no_expiry_mainuser', 'notifications, read:org, repo', null],
    ['ghp_missing_repo_mainuser', 'notifications, read:org', '2027-01-15 12:00:00 UTC'],
    ['ghp_extra_scopes_mainuser', 'notifications, read:org, repo, user, workflow', '2027-01-15 12:00:00 UTC'],
    ['ghp_read_project_mainuser', 'notifications, read:org, read:project, repo', '2027-01-15 12:00:00 UTC'],
    ['ghp_project_mainuser', 'notifications, project, read:org, repo', '2027-01-15 12:00:00 UTC'],
    ['ghp_expiring_mainuser', 'notifications, read:org, repo', '2026-11-19 12:00:00 UTC'],
    ['github_pat_mainuser', null, '2027-01-15 12:00:00 UTC'],
    ['gho_mainuser', 'notifications, read:org, repo', null],
  ])('should send scope and expiry headers for %s', async (token, scopes, expiry) => {
    const { call } = setup(10);
    const response = await call('/user', { token });

    expect(response.headers.get('x-oauth-scopes')).toBe(scopes);
    expect(response.headers.get('github-authentication-token-expiration')).toBe(expiry);
  });
});

describe('GET /users/:login', () => {
  it.each([
    ['dependabot[bot]', 200, 'Bot'],
    ['renovate%5Bbot%5D', 200, 'Bot'],
    ['dependabot', 404, undefined],
    ['mainuser', 404, undefined],
    ['nobody[bot]', 404, undefined],
  ])('should answer %s with %i', async (login, status, type) => {
    const { call } = setup(10);
    const response = await call(`/users/${login}`);
    const body: { type?: string } = await response.json();

    expect(response.status).toBe(status);
    expect(body.type).toBe(type);
  });
});

describe('GET /user/teams', () => {
  it('should return team objects built from the inbox teams', async () => {
    const { state, call } = setup(10);
    const body: { slug: string; name: string; id: number; organization: { login: string } }[] = await (await call('/user/teams')).json();

    expect(body.map((team) => `${team.organization.login}/${team.slug}`)).toEqual(state.accounts.mainuser.inbox.teams);
    expect(body.every((team) => typeof team.name === 'string' && typeof team.id === 'number')).toBe(true);
  });

  it('should paginate with per_page and a Link header', async () => {
    const { call } = setup(10, ['acme/core', 'acme/web', 'tools/ops']);
    const response = await call('/user/teams?per_page=1');
    const body: unknown[] = await response.json();

    expect(body).toHaveLength(1);
    expect(response.headers.get('link')).toContain('rel="next"');
  });
});

describe('GET /notifications', () => {
  it('should return only unread threads, newest first, by default', async () => {
    const { call } = setup();
    const body: { unread: boolean; updated_at: string }[] = await (await call('/notifications')).json();

    expect(body.length).toBeGreaterThan(0);
    expect(body.every((thread) => thread.unread)).toBe(true);
    expect(body.map((thread) => thread.updated_at)).toEqual([...body.map((thread) => thread.updated_at)].sort().reverse());
  });

  it('should include read threads with all=true', async () => {
    const { call } = setup(40);
    const unread: unknown[] = await (await call('/notifications?per_page=50')).json();
    const all: unknown[] = await (await call('/notifications?all=true&per_page=50')).json();

    expect(all.length).toBeGreaterThan(unread.length);
  });

  it('should cap per_page at 50', async () => {
    const { call } = setup();
    const body: unknown[] = await (await call('/notifications?all=true&per_page=500')).json();

    expect(body).toHaveLength(50);
  });

  it('should send polling and validator headers', async () => {
    const { state, call } = setup();
    const response = await call('/notifications?all=true');

    expect(response.headers.get('x-poll-interval')).toBe(String(state.pollInterval));
    expect(response.headers.get('last-modified')).toBe(state.accounts.mainuser.lastModified.toUTCString());
    expect(response.headers.get('etag')).toMatch(/^"[0-9a-f]{64}"$/);
    expect(response.headers.get('x-ratelimit-remaining')).not.toBeNull();
  });

  it('should give different ETags to different queries', async () => {
    const { call } = setup();
    const a = (await call('/notifications?all=true')).headers.get('etag');
    const b = (await call('/notifications')).headers.get('etag');

    expect(a).not.toBe(b);
  });

  it('should walk every Link next and return each thread exactly once, done threads included', async () => {
    const { state, call } = setup(180);
    const doneId = state.accounts.mainuser.inbox.threads[0].notification.id;
    await call(`/notifications/threads/${doneId}`, { method: 'DELETE' });
    const ids: string[] = [];
    let path: string | null = '/notifications?all=true&per_page=50';
    let pages = 0;

    while (path) {
      const response = await call(path);
      const body: { id: string }[] = await response.json();
      ids.push(...body.map((thread) => thread.id));
      path = nextPath(response.headers.get('link'));
      pages += 1;
    }

    const expected = state.accounts.mainuser.inbox.threads.map((thread) => thread.notification.id);
    expect(ids).toContain(doneId);
    expect(pages).toBeGreaterThan(1);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual([...expected].sort());
  });

  it('should add prev, first, and last links on a middle page', async () => {
    const { call } = setup(180);
    const link = (await call('/notifications?all=true&per_page=50&page=2')).headers.get('link');

    expect(link).toContain('rel="prev"');
    expect(link).toContain('rel="first"');
    expect(link).toContain('rel="next"');
    expect(link).toContain('rel="last"');
    expect(link).toContain(`<${ORIGIN}/notifications?`);
  });
});

describe('conditional requests', () => {
  const path = '/notifications?all=true&per_page=50';

  it('should answer 304 for a matching If-None-Match and 200 after a PATCH', async () => {
    const { state, call } = setup();
    const etag = (await call(path)).headers.get('etag') as string;

    const repeat = await call(path, { headers: { 'if-none-match': etag } });
    expect(repeat.status).toBe(304);
    expect(await repeat.text()).toBe('');
    expect(repeat.headers.get('etag')).toBe(etag);

    await call(`/notifications/threads/${firstUnreadId(state)}`, { method: 'PATCH' });
    const afterPatch = await call(path, { headers: { 'if-none-match': etag } });
    expect(afterPatch.status).toBe(200);
    expect(afterPatch.headers.get('etag')).not.toBe(etag);
  });

  it('should ignore If-Modified-Since', async () => {
    const { call } = setup();
    const first = await call(path);

    const repeat = await call(path, { headers: { 'if-modified-since': first.headers.get('last-modified') as string } });

    expect(repeat.status).toBe(200);
  });
});

describe('thread writes', () => {
  it('should mark a thread read on PATCH', async () => {
    const { state, call } = setup();
    const id = firstUnreadId(state);

    const response = await call(`/notifications/threads/${id}`, { method: 'PATCH' });
    const all: { id: string; unread: boolean; last_read_at: string | null }[] = await (await call('/notifications?all=true&per_page=50')).json();
    const unread: { id: string }[] = await (await call('/notifications?per_page=50')).json();

    expect(response.status).toBe(205);
    expect(all.find((thread) => thread.id === id)).toMatchObject({ unread: false, last_read_at: expect.any(String) });
    expect(unread.some((thread) => thread.id === id)).toBe(false);
  });

  it.each([
    ['all=true', [false]],
    ['all=true&is_done=false', [false]],
    ['all=true&is_done=true', [false]],
    ['', []],
  ])('should mark a thread done and read on DELETE, and show it in ?%s with unread %j', async (query, unread) => {
    const { state, call } = setup();
    const id = firstUnreadId(state);

    const response = await call(`/notifications/threads/${id}`, { method: 'DELETE' });
    const body: { id: string; unread: boolean }[] = await (await call(`/notifications?${query}&per_page=50`)).json();

    expect(response.status).toBe(204);
    expect(body.filter((thread) => thread.id === id).map((thread) => thread.unread)).toEqual(unread);
  });

  it('should list only done threads with is_done=true', async () => {
    const { state, call } = setup();
    const ids = state.accounts.mainuser.inbox.threads.slice(0, 2).map((thread) => thread.notification.id);
    for (const id of ids) {
      await call(`/notifications/threads/${id}`, { method: 'DELETE' });
    }

    const body: { id: string }[] = await (await call('/notifications?all=true&is_done=true&per_page=50')).json();

    expect(body.map((thread) => thread.id).sort()).toEqual([...ids].sort());
  });

  it('should accept PATCH and DELETE on a done thread', async () => {
    const { state, call } = setup();
    const id = firstUnreadId(state);
    await call(`/notifications/threads/${id}`, { method: 'DELETE' });

    expect((await call(`/notifications/threads/${id}`, { method: 'PATCH' })).status).toBe(205);
    expect((await call(`/notifications/threads/${id}`, { method: 'DELETE' })).status).toBe(204);
  });

  it('should return the subscription for PUT with ignored true', async () => {
    const { state, call } = setup();
    const response = await call(`/notifications/threads/${firstUnreadId(state)}/subscription`, { method: 'PUT', body: { ignored: true } });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ignored: true, subscribed: false });
  });

  it.each([
    ['PATCH', '/notifications/threads/missing'],
    ['DELETE', '/notifications/threads/missing'],
    ['PUT', '/notifications/threads/missing/subscription'],
  ])('should return 404 for %s %s', async (method, path) => {
    const { call } = setup(10);

    expect((await call(path, { method, body: { ignored: true } })).status).toBe(404);
  });

  it('should bump the version on every mutation', async () => {
    const { state, call } = setup();
    const id = firstUnreadId(state);
    const before = state.accounts.mainuser.version;

    await call(`/notifications/threads/${id}`, { method: 'PATCH' });
    await call(`/notifications/threads/${id}/subscription`, { method: 'PUT', body: { ignored: true } });
    await call(`/notifications/threads/${id}`, { method: 'DELETE' });

    expect(state.accounts.mainuser.version).toBe(before + 3);
  });
});

describe('GET /repos/:owner/:repo/releases/:id', () => {
  it('should return the release from the matching conversation', async () => {
    const { state, call } = setup(200);
    const { conversation, fullName } = firstRelease(state);

    const body = await (await call(`/repos/${fullName}/releases/${conversation.id}`)).json();

    expect(body).toMatchObject({
      name: conversation.name,
      tag_name: conversation.tagName,
      html_url: conversation.htmlUrl,
      body_html: conversation.bodyHtml,
      // The first release is the one published by a bot, whose REST login carries the `[bot]` suffix.
      author: { login: 'github-actions[bot]', avatar_url: conversation.author.avatarUrl, type: 'Bot' },
      published_at: conversation.publishedAt,
      draft: conversation.draft,
      prerelease: conversation.prerelease,
    });
  });

  it('should return 404 for an unknown release', async () => {
    const { state, call } = setup(200);
    const { fullName } = firstRelease(state);

    expect((await call(`/repos/${fullName}/releases/999999999`)).status).toBe(404);
  });
});

describe('GET /repos/:owner/:repo/actions/runs', () => {
  function seededRepo(state: MockState) {
    const { workflowRuns } = state.accounts.mainuser.inbox;
    const fullName = workflowRuns[0].repository.full_name;
    return { fullName, runs: workflowRuns.filter((run) => run.repository.full_name === fullName) };
  }

  it('should list only the repository runs, filtered by branch and status, newest first', async () => {
    const { state, call } = setup();
    const { fullName, runs } = seededRepo(state);
    const branch = runs[0].head_branch as string;

    const body = await (await call(`/repos/${fullName}/actions/runs?branch=${encodeURIComponent(branch)}&status=completed`)).json();

    const expected = runs.filter((run) => run.head_branch === branch);
    expect(body.total_count).toBe(expected.length);
    expect(body.workflow_runs.map((run: { id: number }) => run.id).sort()).toEqual(expected.map((run) => run.id).sort());
    const created = body.workflow_runs.map((run: { created_at: string }) => run.created_at);
    expect(created).toEqual([...created].sort().reverse());
    expect((await (await call(`/repos/${fullName}/actions/runs?status=in_progress`)).json()).workflow_runs).toEqual([]);
  });

  it('should cap the page at per_page and still count every match', async () => {
    const { state, call } = setup();
    const { fullName, runs } = seededRepo(state);
    expect(runs.length).toBeGreaterThan(1);

    const body = await (await call(`/repos/${fullName}/actions/runs?per_page=1`)).json();

    expect(body.workflow_runs).toHaveLength(1);
    expect(body.total_count).toBe(runs.length);
  });

  it('should answer 404 for an unknown repository', async () => {
    const { call } = setup();

    expect((await call('/repos/nobody/nothing/actions/runs')).status).toBe(404);
  });
});

describe('error-case threads', () => {
  it('should answer 404 for the release of "Conversation: release not found"', async () => {
    const { state, call } = setup();
    const thread = state.accounts.mainuser.inbox.threads.find(({ notification }) => notification.subject.title === 'Conversation: release not found');

    const response = await call(new URL(thread?.notification.subject.url ?? '').pathname);

    expect(response.status).toBe(404);
  });

  it('should answer 404 for the runs of the CI run case branch, and list runs for any other branch of that repository', async () => {
    const { call } = setup();
    const runs = (branch: string) => call(`/repos/${ERROR_CASES_REPO}/actions/runs?branch=${encodeURIComponent(branch)}&status=completed&per_page=100`);

    const failing = await runs(ERROR_CASE_CI_BRANCH);
    const other = await runs('main');

    expect(failing.status).toBe(404);
    expect(other.status).toBe(200);
    expect(await other.json()).toEqual({ total_count: 0, workflow_runs: [] });
  });
});

describe('GET /repos/:owner/:repo/pulls', () => {
  function seededPullRequest(state: MockState) {
    for (const { conversation, notification } of state.accounts.mainuser.inbox.threads) {
      if (conversation.kind === 'pullRequest' && conversation.state === 'OPEN') {
        return { conversation, fullName: notification.repository.full_name };
      }
    }
    throw new Error('Inbox has no open pull request');
  }

  it('should list the open pull requests whose head is owner:branch', async () => {
    const { state, call } = setup();
    const { conversation, fullName } = seededPullRequest(state);
    const owner = conversation.headRepository.nameWithOwner.split('/')[0];
    const head = encodeURIComponent(`${owner}:${conversation.headRefName}`);

    const body = await (await call(`/repos/${fullName}/pulls?head=${head}&state=open`)).json();

    expect(body.map((pull: { number: number }) => pull.number)).toEqual([conversation.number]);
  });

  it('should match no pull request for another owner or a bare branch name', async () => {
    const { state, call } = setup();
    const { conversation, fullName } = seededPullRequest(state);

    const otherOwner = await (await call(`/repos/${fullName}/pulls?head=${encodeURIComponent(`nobody:${conversation.headRefName}`)}`)).json();
    const bare = await (await call(`/repos/${fullName}/pulls?head=${encodeURIComponent(conversation.headRefName)}`)).json();

    expect(otherOwner).toEqual([]);
    expect(bare).toEqual([]);
  });

  it('should leave out closed pull requests unless the state asks for them', async () => {
    const { state, call } = setup();
    const { fullName } = seededPullRequest(state);

    const open = await (await call(`/repos/${fullName}/pulls?state=open`)).json();
    const all = await (await call(`/repos/${fullName}/pulls?state=all`)).json();

    expect(open.every((pull: { state: string }) => pull.state === 'open')).toBe(true);
    expect(all.length).toBeGreaterThanOrEqual(open.length);
  });

  it('should answer 404 for an unknown repository', async () => {
    const { call } = setup();

    expect((await call('/repos/nobody/nothing/pulls')).status).toBe(404);
  });
});

describe('GET /repos/:owner/:repo/actions/runs/:run_id/attempts/:attempt_number/jobs', () => {
  it('should list the jobs of the run, and cap them at per_page', async () => {
    const { state, call } = setup();
    const { inbox } = state.accounts.mainuser;
    const run = inbox.workflowRuns.find((candidate) => candidate.conclusion === 'failure');
    if (!run) {
      throw new Error('Inbox has no failed run');
    }
    const jobs = inbox.workflowJobs.filter((job) => job.run_id === run.id);
    const path = `/repos/${run.repository.full_name}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`;

    const body = await (await call(path)).json();
    const capped = await (await call(`${path}?per_page=1`)).json();

    expect(body.total_count).toBe(jobs.length);
    expect(body.jobs.map((job: { id: number }) => job.id)).toEqual(jobs.map((job) => job.id));
    expect(capped.jobs).toHaveLength(1);
    expect(capped.total_count).toBe(jobs.length);
  });

  it('should answer 404 for an unknown run, and for a run of another repository', async () => {
    const { state, call } = setup();
    const { workflowRuns, repos } = state.accounts.mainuser.inbox;
    const run = workflowRuns[0];
    const other = repos.find((repo) => repo.full_name !== run.repository.full_name);

    expect((await call(`/repos/${run.repository.full_name}/actions/runs/1/attempts/1/jobs`)).status).toBe(404);
    expect((await call(`/repos/${other?.full_name}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`)).status).toBe(404);
  });

  it("should answer 404 for an attempt that is not the run's latest", async () => {
    const { state, call } = setup();
    const run = state.accounts.mainuser.inbox.workflowRuns.find((candidate) => candidate.run_attempt === 2);
    if (!run) {
      throw new Error('Inbox has no re-run');
    }
    const base = `/repos/${run.repository.full_name}/actions/runs/${run.id}`;

    expect((await call(`${base}/attempts/1/jobs`)).status).toBe(404);
    expect((await call(`${base}/attempts/3/jobs`)).status).toBe(404);
    expect((await call(`${base}/attempts/2/jobs`)).status).toBe(200);
  });
});

describe('scenarios', () => {
  type Row = [Scenario, number, number, number, number];
  // scenario, GET /user, GET /notifications, PATCH thread, GET release
  it.each<Row>([
    ['none', 200, 200, 205, 200],
    ['forbidden-repo', 200, 200, 205, 200],
    ['empty', 200, 200, 205, 200],
    ['rate-limited', 403, 403, 403, 403],
    ['server-error', 500, 500, 500, 500],
    ['auth-revoked', 401, 401, 401, 401],
    ['action-failure', 200, 200, 422, 200],
    ['ci-runs-error', 200, 200, 205, 200],
  ])('should change only the documented responses in %s', async (scenario, user, notifications, patch, release) => {
    const { state, call } = setup(200);
    const id = firstUnreadId(state);
    const rel = firstRelease(state);
    state.scenario = scenario;

    expect((await call('/user')).status).toBe(user);
    expect((await call('/notifications')).status).toBe(notifications);
    expect((await call(`/notifications/threads/${id}`, { method: 'PATCH' })).status).toBe(patch);
    expect((await call(`/repos/${rel.fullName}/releases/${rel.conversation.id}`)).status).toBe(release);
  });

  it('should fail only the workflow runs list in the ci-runs-error scenario', async () => {
    const { state, call } = setup();
    const run = state.accounts.mainuser.inbox.workflowRuns[0];
    const fullName = run.repository.full_name;
    state.scenario = 'ci-runs-error';

    expect((await call(`/repos/${fullName}/actions/runs`)).status).toBe(500);
    expect((await call(`/repos/${fullName}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`)).status).toBe(200);
  });

  it('should return an empty list in the empty scenario', async () => {
    const { state, call } = setup();
    state.scenario = 'empty';

    expect(await (await call('/notifications?all=true')).json()).toEqual([]);
  });

  it('should send retry-after and zero remaining in the rate-limited scenario', async () => {
    const { state, call } = setup(10);
    state.scenario = 'rate-limited';
    const response = await call('/notifications');

    expect(await response.json()).toEqual({ message: 'API rate limit exceeded' });
    expect(response.headers.get('retry-after')).toBe('120');
    expect(response.headers.get('x-ratelimit-remaining')).toBe('0');
  });

  it('should delay responses by 3 seconds in the slow scenario', async () => {
    vi.useFakeTimers();
    try {
      const { state, call } = setup(10);
      state.scenario = 'slow';
      let settled = false;
      const pending = call('/user').then((response) => {
        settled = true;
        return response;
      });

      await vi.advanceTimersByTimeAsync(2900);
      expect(settled).toBe(false);

      await vi.advanceTimersByTimeAsync(200);
      expect((await pending).status).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });
});
