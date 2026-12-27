import { createHash } from 'node:crypto';
import { delay, http, HttpResponse, type RequestHandler } from 'msw';
import type { AccountName } from '../accounts';
import { mockAvatarUrl } from '../data/avatar';
import { deploymentRunsOf } from '../data/deployment-runs';
import type { MockNotification, MockThread } from '../data/generate-inbox';
import type { MockState } from '../mock-state';
import { authenticate, tokenKind, tokenScopes } from './accepted-token';

const DAY_MS = 86_400_000;
const SLOW_DELAY_MS = 3000;
const RATE_LIMIT = 5000;
const NOTIFICATIONS_MAX_PER_PAGE = 50;
const TEAMS_MAX_PER_PAGE = 100;
const TEAMS_DEFAULT_PER_PAGE = 30;
const ACTIONS_MAX_PER_PAGE = 100;
const ACTIONS_DEFAULT_PER_PAGE = 30;
/** The bot accounts the mock inbox has, by login without the `[bot]` suffix. */
const MOCK_BOTS = new Set(['dependabot', 'renovate', 'github-actions', 'codecov']);

type AuthResult = { ok: true; token: string; account: AccountName } | { ok: false };

function readToken(request: Request, state: MockState): AuthResult {
  const header = request.headers.get('authorization');
  const match = header ? /^(?:Bearer|token)\s+(\S+)$/i.exec(header.trim()) : null;
  const account = match ? authenticate(state, match[1]) : null;
  if (!match || account === null) {
    return { ok: false };
  }
  return { ok: true, token: match[1], account };
}

function formatExpiry(date: Date): string {
  return `${date.toISOString().slice(0, 19).replace('T', ' ')} UTC`;
}

function tokenHeaders(state: MockState, token: string, now: Date): Record<string, string> {
  const kind = tokenKind(token);
  const scopes = tokenScopes(state, token);
  const headers: Record<string, string> = scopes === null ? {} : { 'x-oauth-scopes': scopes.join(', ') };
  if (kind === 'ghp_no_expiry' || token.startsWith('gho_')) {
    return headers;
  }
  const expiresInDays = kind === 'ghp_expiring' ? 3 : 60;
  return { ...headers, 'github-authentication-token-expiration': formatExpiry(new Date(now.getTime() + expiresInDays * DAY_MS)) };
}

function rateLimitHeaders(resetFrom: Date, remaining = RATE_LIMIT - 1): Record<string, string> {
  return {
    'x-ratelimit-limit': String(RATE_LIMIT),
    'x-ratelimit-remaining': String(remaining),
    'x-ratelimit-reset': String(Math.floor((resetFrom.getTime() + 3_600_000) / 1000)),
  };
}

function parsePositiveInt(value: string | null, fallback: number): number {
  const parsed = value === null ? NaN : Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 1 ? parsed : fallback;
}

function buildLinkHeader(url: URL, page: number, perPage: number, total: number): string | null {
  const last = Math.max(1, Math.ceil(total / perPage));
  const pageUrl = (target: number) => {
    const next = new URL(url);
    next.searchParams.set('page', String(target));
    next.searchParams.set('per_page', String(perPage));
    return `${url.origin}${next.pathname}${next.search}`;
  };
  const links: string[] = [];
  if (page > 1) {
    links.push(`<${pageUrl(page - 1)}>; rel="prev"`);
  }
  if (page < last) {
    links.push(`<${pageUrl(page + 1)}>; rel="next"`, `<${pageUrl(last)}>; rel="last"`);
  }
  if (page > 1) {
    links.push(`<${pageUrl(1)}>; rel="first"`);
  }
  return links.length > 0 ? links.join(', ') : null;
}

function strongEtag(version: number, url: URL): string {
  return `"${createHash('sha256').update(`${version}:${url.pathname}${url.search}`).digest('hex')}"`;
}

function matchesEtag(header: string | null, etag: string): boolean {
  return header !== null && header.split(',').some((candidate) => candidate.trim() === etag);
}

/** A made-up ID in GitHub's format, always the same for one notification. */
function mockAdvisoryId(notificationId: string): string {
  const letters = '23456789cfghjmpqrvwx';
  const characters = [...createHash('sha256').update(notificationId).digest()].slice(0, 12).map((byte) => letters[byte % letters.length]);
  return `GHSA-${characters.join('').replace(/(.{4})(?=.)/g, '$1-')}`;
}

function teamObject(entry: string, index: number) {
  const [org, slug] = entry.split('/');
  return {
    id: 1000 + index,
    node_id: `T_${index}`,
    name: slug,
    slug,
    description: null,
    privacy: 'closed',
    permission: 'pull',
    html_url: `https://github.com/orgs/${org}/teams/${slug}`,
    organization: { login: org, id: 2000 + index },
  };
}

export function createRestHandlers(state: MockState): RequestHandler[] {
  // New activity replaces a thread's notification object, so the thread leaves this set, the way
  // GitHub moves a done thread back to the inbox.
  const done = new WeakSet<MockNotification>();

  // GitHub accepts a PATCH or DELETE on a done thread, so a done thread is still found.
  const findNotification = (account: AccountName, id: string) => state.accounts[account].inbox.threads.find((thread) => thread.notification.id === id)?.notification;

  type Context = { request: Request; params: Record<string, string | readonly string[] | undefined> };
  type Options = { threadWrite?: boolean };

  const guarded = (resolve: (context: Context, auth: { token: string; account: AccountName }) => Response | Promise<Response>, { threadWrite = false }: Options = {}) => {
    return async (context: Context): Promise<Response> => {
      if (state.scenario === 'slow') {
        await delay(SLOW_DELAY_MS);
      }
      if (state.scenario === 'server-error') {
        return HttpResponse.json({ message: 'Server Error' }, { status: 500 });
      }
      if (state.scenario === 'rate-limited') {
        return HttpResponse.json({ message: 'API rate limit exceeded' }, { status: 403, headers: { 'retry-after': '120', ...rateLimitHeaders(state.now(), 0) } });
      }
      const auth = readToken(context.request, state);
      if (state.scenario === 'auth-revoked' || !auth.ok) {
        return HttpResponse.json({ message: 'Bad credentials' }, { status: 401 });
      }
      if (threadWrite && state.scenario === 'action-failure') {
        return HttpResponse.json({ message: 'Unprocessable Entity' }, { status: 422 });
      }
      return resolve(context, auth);
    };
  };

  const notFound = () => HttpResponse.json({ message: 'Not Found' }, { status: 404 });

  /** The answer of a mock case whose conversation request fails, or null to answer normally. The REST cases fail only as not found. */
  const conversationFailure = ({ failure, notification }: MockThread): Response | null => {
    if (failure?.operation !== 'conversation') {
      return null;
    }
    if (failure.kind !== 'notFound' || failure.timing !== undefined) {
      throw new Error(`The REST handlers fail a conversation only as not found, every time: ${notification.subject.title}`);
    }
    return notFound();
  };

  return [
    http.get(
      '/user',
      guarded((_context, { token, account }) => {
        const { inbox, lastModified } = state.accounts[account];
        const { user } = inbox;
        return HttpResponse.json(
          {
            id: user.id,
            login: user.login,
            avatar_url: user.avatarUrl,
            html_url: `https://github.com/${user.login}`,
            type: 'User',
            name: user.login,
          },
          { headers: { ...tokenHeaders(state, token, lastModified), ...rateLimitHeaders(lastModified) } }
        );
      })
    ),

    http.get(
      '/users/:login',
      guarded(({ params }, { account }) => {
        const login = String(params.login);
        const name = login.replace(/\[bot\]$/i, '');
        if (!login.toLowerCase().endsWith('[bot]') || !MOCK_BOTS.has(name.toLowerCase())) {
          return notFound();
        }
        const { lastModified } = state.accounts[account];
        return HttpResponse.json({ login: `${name}[bot]`, avatar_url: mockAvatarUrl(name), type: 'Bot', html_url: `https://github.com/apps/${name}` }, { headers: rateLimitHeaders(lastModified) });
      })
    ),

    http.get(
      '/user/teams',
      guarded(({ request }, { account }) => {
        const { inbox, lastModified } = state.accounts[account];
        const url = new URL(request.url);
        const perPage = Math.min(parsePositiveInt(url.searchParams.get('per_page'), TEAMS_DEFAULT_PER_PAGE), TEAMS_MAX_PER_PAGE);
        const page = parsePositiveInt(url.searchParams.get('page'), 1);
        const all = inbox.teams.map(teamObject);
        const headers: Record<string, string> = rateLimitHeaders(lastModified);
        const link = buildLinkHeader(url, page, perPage, all.length);
        if (link) {
          headers.link = link;
        }
        return HttpResponse.json(all.slice((page - 1) * perPage, page * perPage), { headers });
      })
    ),

    http.get(
      '/notifications',
      guarded(({ request }, { account }) => {
        const { inbox, version, lastModified, firstAnswers } = state.accounts[account];
        const url = new URL(request.url);
        const showAll = url.searchParams.get('all') === 'true';
        // Mirrors observed GitHub behavior: `is_done=true` lists only done threads, and `is_done=false`
        // is ignored, so every other listing still includes done threads (read, since Done marks them read).
        const onlyDone = url.searchParams.get('is_done') === 'true';
        const perPage = Math.min(parsePositiveInt(url.searchParams.get('per_page'), NOTIFICATIONS_MAX_PER_PAGE), NOTIFICATIONS_MAX_PER_PAGE);
        const page = parsePositiveInt(url.searchParams.get('page'), 1);
        const etag = strongEtag(version, url);
        const headers: Record<string, string> = {
          etag,
          'last-modified': lastModified.toUTCString(),
          'x-poll-interval': String(state.pollInterval),
          ...rateLimitHeaders(lastModified),
        };
        if (matchesEtag(request.headers.get('if-none-match'), etag)) {
          return new Response(null, { status: 304, headers });
        }
        const visible =
          state.scenario === 'empty'
            ? []
            : inbox.threads
                .map((thread) => thread.notification)
                .filter((notification) => (!onlyDone || done.has(notification)) && (showAll || notification.unread))
                .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
        const link = buildLinkHeader(url, page, perPage, visible.length);
        if (link) {
          headers.link = link;
        }
        const listed = visible.slice((page - 1) * perPage, page * perPage);
        // A refresh mock case fails once the app has seen its moved `updated_at`, which this listing shows.
        for (const notification of listed) {
          const first = firstAnswers.get(notification.id);
          if (first) {
            first.listed = true;
          }
        }
        return HttpResponse.json(listed, { headers });
      })
    ),

    http.patch(
      '/notifications/threads/:id',
      guarded(
        ({ params }, { account }) => {
          const notification = findNotification(account, String(params.id));
          if (!notification) {
            return notFound();
          }
          notification.unread = false;
          state.touch(account);
          const { lastModified } = state.accounts[account];
          notification.last_read_at = lastModified.toISOString();
          return new Response(null, { status: 205, headers: rateLimitHeaders(lastModified) });
        },
        { threadWrite: true }
      )
    ),

    http.delete(
      '/notifications/threads/:id',
      guarded(
        ({ params }, { account }) => {
          const notification = findNotification(account, String(params.id));
          if (!notification) {
            return notFound();
          }
          done.add(notification);
          notification.unread = false;
          state.touch(account);
          const { lastModified } = state.accounts[account];
          notification.last_read_at = lastModified.toISOString();
          return new Response(null, { status: 204, headers: rateLimitHeaders(lastModified) });
        },
        { threadWrite: true }
      )
    ),

    http.put(
      '/notifications/threads/:id/subscription',
      guarded(
        async ({ request, params }, { account }) => {
          const notification = findNotification(account, String(params.id));
          if (!notification) {
            return notFound();
          }
          const body: unknown = await request.json().catch(() => ({}));
          const ignored = typeof body === 'object' && body !== null && 'ignored' in body && body.ignored === true;
          state.touch(account);
          const { lastModified } = state.accounts[account];
          const base = `https://api.github.com/notifications/threads/${notification.id}`;
          return HttpResponse.json(
            {
              subscribed: !ignored,
              ignored,
              reason: null,
              created_at: lastModified.toISOString(),
              url: `${base}/subscription`,
              thread_url: base,
            },
            { headers: rateLimitHeaders(lastModified) }
          );
        },
        { threadWrite: true }
      )
    ),

    http.get(
      '/repos/:owner/:repo/releases/:id',
      guarded(({ params }, { account }) => {
        const { inbox, lastModified } = state.accounts[account];
        const fullName = `${String(params.owner)}/${String(params.repo)}`;
        const id = Number(params.id);
        for (const thread of inbox.threads) {
          const { conversation, notification } = thread;
          if (conversation.kind === 'release' && conversation.id === id && notification.repository.full_name === fullName) {
            const failed = conversationFailure(thread);
            if (failed) {
              return failed;
            }
            return HttpResponse.json(
              {
                id: conversation.id,
                name: conversation.name,
                tag_name: conversation.tagName,
                html_url: conversation.htmlUrl,
                body_html: conversation.bodyHtml,
                author: { login: conversation.author.isBot ? `${conversation.author.login}[bot]` : conversation.author.login, avatar_url: conversation.author.avatarUrl, type: conversation.author.isBot ? 'Bot' : 'User' },
                published_at: conversation.publishedAt,
                draft: conversation.draft,
                prerelease: conversation.prerelease,
              },
              { headers: rateLimitHeaders(lastModified) }
            );
          }
        }
        return notFound();
      })
    ),

    http.get(
      '/repos/:owner/:repo/security-advisories',
      guarded(({ params }, { account }) => {
        const { inbox, lastModified } = state.accounts[account];
        const fullName = `${String(params.owner)}/${String(params.repo)}`;
        if (!inbox.repos.some((repo) => repo.full_name === fullName)) {
          return notFound();
        }
        const advisories = inbox.threads
          .map((thread) => thread.notification)
          .filter(({ repository, subject }) => repository.full_name === fullName && subject.type === 'RepositoryAdvisory')
          .map(({ id, repository, subject, updated_at }) => {
            const ghsaId = mockAdvisoryId(id);
            return { ghsa_id: ghsaId, summary: subject.title, html_url: `${repository.html_url}/security/advisories/${ghsaId}`, state: 'triage', updated_at };
          });
        return HttpResponse.json(advisories, { headers: rateLimitHeaders(lastModified) });
      })
    ),

    http.get(
      '/repos/:owner/:repo/actions/runs',
      guarded(({ request, params }, { account }) => {
        const { inbox, lastModified } = state.accounts[account];
        const fullName = `${String(params.owner)}/${String(params.repo)}`;
        if (!inbox.repos.some((repo) => repo.full_name === fullName)) {
          return notFound();
        }
        if (state.scenario === 'ci-runs-error') {
          return HttpResponse.json({ message: 'Server Error' }, { status: 500 });
        }
        const url = new URL(request.url);
        const actor = url.searchParams.get('actor');
        // Only the lookup of a deployment review request filters by actor, and only it gets those runs.
        if (actor !== null) {
          const [from, to] = (url.searchParams.get('created') ?? '..').split('..');
          const deployments = deploymentRunsOf(inbox.threads, fullName)
            .filter(({ actor: login, run }) => login === actor && run.created_at >= from && run.created_at <= to)
            .map(({ run }) => run);
          return HttpResponse.json({ total_count: deployments.length, workflow_runs: deployments }, { headers: rateLimitHeaders(lastModified) });
        }
        const branch = url.searchParams.get('branch');
        // A CI notification names its branch in the title, and the app asks for that branch's runs.
        const ciThread =
          branch === null ? undefined : inbox.threads.find(({ notification }) => notification.repository.full_name === fullName && notification.subject.type === 'CheckSuite' && notification.subject.title.endsWith(` for ${branch} branch`));
        const failed = ciThread === undefined ? null : conversationFailure(ciThread);
        if (failed) {
          return failed;
        }
        const status = url.searchParams.get('status');
        const perPage = Math.min(parsePositiveInt(url.searchParams.get('per_page'), ACTIONS_DEFAULT_PER_PAGE), ACTIONS_MAX_PER_PAGE);
        const matching = inbox.workflowRuns
          .filter((run) => run.repository.full_name === fullName && (branch === null || run.head_branch === branch) && (status === null || run.status === status))
          .sort((a, b) => b.created_at.localeCompare(a.created_at));
        return HttpResponse.json({ total_count: matching.length, workflow_runs: matching.slice(0, perPage) }, { headers: rateLimitHeaders(lastModified) });
      })
    ),

    http.get(
      '/repos/:owner/:repo/actions/runs/:run_id/attempts/:attempt_number/jobs',
      guarded(({ request, params }, { account }) => {
        const { inbox, lastModified } = state.accounts[account];
        const fullName = `${String(params.owner)}/${String(params.repo)}`;
        const runId = Number(params.run_id);
        const deployment = deploymentRunsOf(inbox.threads, fullName).find(({ run }) => run.id === runId);
        if (deployment) {
          return HttpResponse.json({ total_count: deployment.jobs.length, jobs: deployment.jobs }, { headers: rateLimitHeaders(lastModified) });
        }
        // The mock keeps only the latest attempt of a run.
        if (!inbox.workflowRuns.some((run) => run.id === runId && run.repository.full_name === fullName && run.run_attempt === Number(params.attempt_number))) {
          return notFound();
        }
        const perPage = Math.min(parsePositiveInt(new URL(request.url).searchParams.get('per_page'), ACTIONS_DEFAULT_PER_PAGE), ACTIONS_MAX_PER_PAGE);
        const jobs = inbox.workflowJobs.filter((job) => job.run_id === runId);
        return HttpResponse.json({ total_count: jobs.length, jobs: jobs.slice(0, perPage) }, { headers: rateLimitHeaders(lastModified) });
      })
    ),

    ...(['pending_deployments', 'approvals'] as const).map((list) =>
      http.get(
        `/repos/:owner/:repo/actions/runs/:run_id/${list}`,
        guarded(({ params }, { account }) => {
          const { inbox, lastModified } = state.accounts[account];
          const deployment = deploymentRunsOf(inbox.threads, `${String(params.owner)}/${String(params.repo)}`).find(({ run }) => run.id === Number(params.run_id));
          if (!deployment) {
            return notFound();
          }
          return HttpResponse.json(list === 'approvals' ? deployment.approvals : deployment.pendingDeployments, { headers: rateLimitHeaders(lastModified) });
        })
      )
    ),
  ];
}
