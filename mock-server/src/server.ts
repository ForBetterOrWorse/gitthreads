import { createServer } from '@msw/serve';
import { http } from 'msw';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { createControlHandlers, type ControlHooks } from './control';
import { createGithubStatusHandlers } from './handlers/github-status';
import { createGraphqlHandlers } from './handlers/graphql';
import { createOAuthHandlers } from './handlers/oauth';
import { createRestHandlers } from './handlers/rest';
import { createNewsHandlers } from './handlers/news';
import { createUpdateHandlers, readUpdateOptions, type UpdateOptions } from './handlers/updates';
import { createMockState, type MockState } from './mock-state';

export const DEFAULT_PORT = 4010;
export const DEFAULT_CONTROL_PORT = 4011;
const DEFAULT_SEED = 1;
const DEFAULT_THREAD_COUNT = 200;
const HOST = '127.0.0.1';

export interface MockServerOptions {
  port?: number;
  /** Port for the control listener. 0 picks a free port, which keeps tests from colliding. */
  controlPort?: number;
  seed?: number;
  threadCount?: number;
  /** Serves a locally signed update at `/updates/*`. Without it `/updates/latest.json` answers `204`. */
  update?: UpdateOptions;
  /** Receives one line per API request: `<METHOD> <path>`, plus the GraphQL operation name. Off by default. */
  log?: (line: string) => void;
}

export interface RunningMockServer {
  /** The API listener. Closed while the state is offline. */
  server: Server;
  /** The control listener. It serves only `/__mock/*` and stays up while offline. */
  controlServer: Server;
  state: MockState;
  url: string;
  controlUrl: string;
  /** Stops both listeners and drops open connections. */
  close(): Promise<void>;
}

async function graphqlOperationName(request: Request): Promise<string | null> {
  try {
    const body: unknown = await request.clone().json();
    const name = typeof body === 'object' && body !== null && 'operationName' in body ? body.operationName : null;
    return typeof name === 'string' ? name : null;
  } catch {
    return null;
  }
}

/** A handler that logs each request and then lets the next handler answer it. */
function createLogHandler(log: (line: string) => void) {
  return http.all('*', async ({ request }) => {
    const { pathname } = new URL(request.url);
    const operation = request.method === 'POST' && pathname === '/graphql' ? await graphqlOperationName(request) : null;
    log(operation === null ? `${request.method} ${pathname}` : `${request.method} ${pathname} ${operation}`);
  });
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => {
      server.off('error', reject);
      resolve((server.address() as AddressInfo).port);
    });
  });
}

function stop(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

export async function startMockServer({ port = DEFAULT_PORT, controlPort = 0, seed = DEFAULT_SEED, threadCount = DEFAULT_THREAD_COUNT, update, log }: MockServerOptions = {}): Promise<RunningMockServer> {
  const state = createMockState({ seed, threadCount });
  let boundPort = port;
  const hooks: ControlHooks = {
    async setOffline(on) {
      if (on === state.offline) {
        return;
      }
      if (on) {
        await stop(server);
      } else {
        await listen(server, boundPort);
      }
      state.offline = on;
    },
  };
  const server = createServer(
    ...(log ? [createLogHandler(log)] : []),
    ...createRestHandlers(state),
    ...createGraphqlHandlers(state),
    ...createOAuthHandlers(state),
    ...createUpdateHandlers(update),
    ...createNewsHandlers(),
    ...createGithubStatusHandlers(state),
    ...createControlHandlers(state, hooks)
  );
  const controlServer = createServer(...createControlHandlers(state, hooks));
  boundPort = await listen(server, port);
  let boundControlPort: number;
  try {
    boundControlPort = await listen(controlServer, controlPort);
  } catch (error) {
    await stop(server);
    throw error;
  }
  return {
    server,
    controlServer,
    state,
    url: `http://${HOST}:${boundPort}`,
    controlUrl: `http://${HOST}:${boundControlPort}`,
    async close() {
      await Promise.all([state.offline ? Promise.resolve() : stop(server), stop(controlServer)]);
    },
  };
}

export function readEnvInt(value: string | undefined, fallback: number, minimum: number): number {
  const parsed = value === undefined || value.trim() === '' ? NaN : Number(value);
  return Number.isInteger(parsed) && parsed >= minimum ? parsed : fallback;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { env } = process;
  const { url, controlUrl } = await startMockServer({
    port: readEnvInt(env.MOCK_PORT, DEFAULT_PORT, 0),
    controlPort: readEnvInt(env.MOCK_CONTROL_PORT, DEFAULT_CONTROL_PORT, 0),
    seed: readEnvInt(env.MOCK_SEED, DEFAULT_SEED, 0),
    threadCount: readEnvInt(env.MOCK_THREADS, DEFAULT_THREAD_COUNT, 0),
    update: readUpdateOptions(env),
    log: console.log,
  });
  console.log(`GitThreads mock server listening on ${url} (control on ${controlUrl})`);
}
