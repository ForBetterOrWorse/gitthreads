import { accountNames, isAccountName } from './accounts';
import { isTickKind, tickKinds } from './control';
import { accountDeviceOutcomes, deviceOutcomes, githubStatusStates, scenarios } from './mock-state';
import { DEFAULT_CONTROL_PORT, readEnvInt } from './server';

export const USAGE = `Usage:
  pnpm mock:tick [${tickKinds.join('|')}] [${accountNames.join('|')}]   (no account: every account but emptyuser)
  pnpm mock:tick scenario <${scenarios.join('|')}>
  pnpm mock:tick github-status <${githubStatusStates.join('|')}>
  pnpm mock:tick device-flow <${deviceOutcomes.filter((outcome) => !accountDeviceOutcomes.includes(outcome)).join('|')}>
  pnpm mock:tick device-flow <${accountDeviceOutcomes.join('|')}> <${accountNames.join('|')}>
  pnpm mock:tick oauth-lifetime <seconds>   (access tokens issued from now on)
  pnpm mock:tick oauth-expire               (every issued access token gets 401 until refreshed)
  pnpm mock:tick offline|online
  pnpm mock:tick reset`;

export interface Command {
  path: string;
  body?: unknown;
}

export function parseCommand(args: string[]): Command | null {
  const [first = 'new', second] = args;
  if (first === 'reset' && args.length === 1) {
    return { path: '/__mock/reset' };
  }
  if ((first === 'offline' || first === 'online') && args.length === 1) {
    return { path: '/__mock/offline', body: { on: first === 'offline' } };
  }
  if (first === 'scenario' && args.length === 2) {
    return { path: '/__mock/scenario', body: { name: second } };
  }
  if (first === 'github-status' && args.length === 2) {
    return { path: '/__mock/github-status', body: { state: second } };
  }
  if (first === 'device-flow' && (args.length === 2 || args.length === 3)) {
    return { path: '/__mock/device-flow', body: { outcome: second, account: args[2] } };
  }
  if (first === 'oauth-lifetime' && args.length === 2) {
    return { path: '/__mock/oauth-lifetime', body: { seconds: Number(second) } };
  }
  if (first === 'oauth-expire' && args.length === 1) {
    return { path: '/__mock/oauth-expire' };
  }
  if (isTickKind(first) && args.length <= 2 && (second === undefined || isAccountName(second))) {
    return { path: '/__mock/tick', body: { kind: first, account: second } };
  }
  return null;
}

export type CommandResult = { ok: true; text: string } | { ok: false; message: string };

/** Posts a command to the control listener, which stays up while the API listener is offline. */
export async function sendCommand(command: Command, env: NodeJS.ProcessEnv = process.env): Promise<CommandResult> {
  const port = readEnvInt(env.MOCK_CONTROL_PORT, DEFAULT_CONTROL_PORT, 1);
  const url = `http://127.0.0.1:${port}${command.path}`;
  let response: Response;
  try {
    response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(command.body ?? {}) });
  } catch {
    return { ok: false, message: `Couldn't reach the mock control port at ${url}. Start the server with "pnpm mock-server".` };
  }
  const text = await response.text();
  return response.ok ? { ok: true, text } : { ok: false, message: `Mock server answered ${response.status}: ${text}` };
}
