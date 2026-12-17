import { Agent, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readEnvInt, startMockServer, type RunningMockServer } from './server';

const running: RunningMockServer[] = [];

async function start(): Promise<RunningMockServer> {
  const instance = await startMockServer({ port: 0, seed: 3, threadCount: 60 });
  running.push(instance);
  return instance;
}

afterEach(async () => {
  await Promise.all(running.splice(0).map((instance) => instance.close()));
});

const auth = { authorization: 'Bearer ghp_mainuser' };

describe('mock server', () => {
  it('should serve the device-flow endpoints on the API listener', async () => {
    const { url } = await start();

    const response = await fetch(`${url}/login/device/code`, { method: 'POST', headers: { accept: 'application/json' }, body: new URLSearchParams({ client_id: 'mock-client-id' }) });

    expect(await response.json()).toMatchObject({ user_code: 'MOCK-0000' });
  });

  it('should bind to 127.0.0.1 only', async () => {
    const { server, url } = await start();

    const address = server.address() as AddressInfo;

    expect(address.address).toBe('127.0.0.1');
    expect(url).toBe(`http://127.0.0.1:${address.port}`);
  });

  it('should answer 304 to a conditional request until a tick changes the inbox', async () => {
    const { url } = await start();
    const first = await fetch(`${url}/notifications?all=true`, { headers: auth });
    const etag = first.headers.get('etag') ?? '';
    const conditional = { ...auth, 'if-none-match': etag };

    const before = await fetch(`${url}/notifications?all=true`, { headers: conditional });
    const tick = await fetch(`${url}/__mock/tick`, { method: 'POST', body: JSON.stringify({ kind: 'new', account: 'mainuser' }) });
    const threadId = ((await tick.json()) as { threads: Record<string, string> }).threads.mainuser;
    const after = await fetch(`${url}/notifications?all=true`, { headers: conditional });
    const threads = (await after.json()) as { id: string }[];

    expect(before.status).toBe(304);
    expect(after.status).toBe(200);
    expect(threads[0].id).toBe(threadId);
  });

  it('should answer a GraphQL POST over HTTP', async () => {
    const { url, state } = await start();
    const thread = state.accounts.mainuser.inbox.threads.find((candidate) => candidate.conversation.kind === 'issue');
    if (thread?.conversation.kind !== 'issue') {
      throw new Error('Inbox has no issue');
    }
    const [owner, name] = thread.notification.repository.full_name.split('/');

    const response = await fetch(`${url}/graphql`, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json' },
      body: JSON.stringify({
        query: 'query IssueConversation($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { issue(number: $number) { title } } }',
        variables: { owner, name, number: thread.conversation.number },
        operationName: 'IssueConversation',
      }),
    });
    const body = (await response.json()) as { data: { repository: { issue: { title: string } } } };

    expect(body.data.repository.issue.title).toBe(thread.conversation.title);
  });
});

describe('GitHub status', () => {
  it('should serve an incident with updates for each stage in newest-first order', async () => {
    const { url, controlUrl } = await start();

    await fetch(`${controlUrl}/__mock/github-status`, { method: 'POST', body: JSON.stringify({ state: 'incident-unlisted' }) });
    const response = await fetch(`${url}/github-status/summary.json`);
    const summary = (await response.json()) as { incidents: { status: string; incident_updates: { status: string; display_at: string }[] }[] };
    const incident = summary.incidents[0];

    expect(incident.status).toBe('monitoring');
    expect(incident.incident_updates.map((update) => update.status)).toEqual(['monitoring', 'identified', 'investigating']);
    const times = incident.incident_updates.map((update) => Date.parse(update.display_at));
    expect(times[0]).toBeGreaterThan(times[1]);
    expect(times[1]).toBeGreaterThan(times[2]);
  });

  it('should answer 400 to an unknown state', async () => {
    const { controlUrl } = await start();

    const response = await fetch(`${controlUrl}/__mock/github-status`, { method: 'POST', body: JSON.stringify({ state: 'melting' }) });

    expect(response.status).toBe(400);
  });

  it('should answer 503 from the summary once the state is down', async () => {
    const { url, controlUrl } = await start();

    await fetch(`${controlUrl}/__mock/github-status`, { method: 'POST', body: JSON.stringify({ state: 'down' }) });

    expect((await fetch(`${url}/github-status/summary.json`)).status).toBe(503);
  });
});

describe('offline mode', () => {
  function post(url: string, path: string, body: unknown): Promise<Response> {
    return fetch(`${url}${path}`, { method: 'POST', body: JSON.stringify(body) });
  }

  function get(url: string, agent?: Agent): Promise<number> {
    return new Promise((resolve, reject) => {
      const req = request(`${url}/notifications?all=true`, { headers: auth, agent }, (response) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode ?? 0));
      });
      req.on('error', reject);
      req.end();
    });
  }

  it('should refuse connections on the API port, even over a kept-alive connection, and keep the control port up', async () => {
    const { url, controlUrl, state } = await start();
    const agent = new Agent({ keepAlive: true });

    const before = await get(url, agent);
    const toggle = await post(controlUrl, '/__mock/offline', { on: true });
    const refused = await get(url, agent).catch((error: NodeJS.ErrnoException) => error.code);
    const control = await post(controlUrl, '/__mock/tick', { kind: 'new' });
    agent.destroy();

    expect(before).toBe(200);
    expect(await toggle.json()).toEqual({ offline: true });
    expect(state.offline).toBe(true);
    expect(refused).toBe('ECONNREFUSED');
    expect(control.status).toBe(200);
  });

  it('should serve the API again on the same port after going back online', async () => {
    const { url, controlUrl } = await start();

    await post(controlUrl, '/__mock/offline', { on: true });
    await post(controlUrl, '/__mock/offline', { on: true });
    const toggle = await post(controlUrl, '/__mock/offline', { on: false });

    expect(await toggle.json()).toEqual({ offline: false });
    expect(await get(url)).toBe(200);
  });

  it('should reject an offline body without a boolean', async () => {
    const { controlUrl, state } = await start();

    const response = await post(controlUrl, '/__mock/offline', { on: 'yes' });

    expect(response.status).toBe(400);
    expect(state.offline).toBe(false);
  });
});

describe('readEnvInt', () => {
  it.each([
    ['4011', 4010, 0, 4011],
    ['0', 4010, 0, 0],
    ['abc', 4010, 0, 4010],
    ['12.5', 4010, 0, 4010],
    ['-3', 4010, 0, 4010],
    ['', 4010, 0, 4010],
    [undefined, 4010, 0, 4010],
    ['0', 4010, 1, 4010],
  ])('should read %s with fallback %i and minimum %i as %i', (value, fallback, minimum, expected) => {
    expect(readEnvInt(value, fallback, minimum)).toBe(expected);
  });
});
