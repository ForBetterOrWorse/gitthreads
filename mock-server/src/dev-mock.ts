import { spawn, type ChildProcess } from 'node:child_process';
import process from 'node:process';
import { sendCommand } from './control-client';
import { appModeFor } from './dev-app-modes';
import { formatKeyList, resolveKey } from './dev-keys';

const SERVER_READY = 'mock server listening';
const appMode = appModeFor(process.argv[2]);
const state = { offline: false };
let stopping = false;

function log(message: string): void {
  console.log(`[mock] ${message}`);
}

function printKeys(): void {
  console.log(`\n${formatKeyList()}\n`);
}

function launch(script: string, onOutput: (chunk: string) => void): ChildProcess {
  // A separate process group lets cleanup stop pnpm together with the processes it started.
  // Piped output is not a TTY, so ask the tools to keep their colors.
  const env = { ...process.env, FORCE_COLOR: '1', CARGO_TERM_COLOR: 'always' };
  const child = spawn('pnpm', [script], { stdio: ['ignore', 'pipe', 'pipe'], detached: true, env });
  const forward = (stream: NodeJS.WriteStream) => (chunk: Buffer) => {
    stream.write(chunk);
    onOutput(chunk.toString());
  };
  child.stdout?.on('data', forward(process.stdout));
  child.stderr?.on('data', forward(process.stderr));
  child.on('exit', () => shutdown(0));
  return child;
}

function killGroup(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) {
    return;
  }
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {
    // Already gone.
  }
}

function shutdown(code: number): void {
  if (stopping) {
    return;
  }
  stopping = true;
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(false);
  }
  process.stdin.pause();
  killGroup(server);
  killGroup(app);
  process.exitCode = code;
}

let appListed = false;
const server = launch('mock-server', (text) => {
  if (text.includes(SERVER_READY)) {
    printKeys();
  }
});
// The key list is printed again once the app starts, so it lands below the build log.
const app = launch(appMode.script, (text) => {
  if (!appListed && appMode.started.test(text)) {
    appListed = true;
    printKeys();
  }
});

async function handleKey(key: string): Promise<void> {
  const action = resolveKey(key, state);
  if (action.kind === 'quit') {
    shutdown(0);
  } else if (action.kind === 'help' || action.kind === 'unknown') {
    printKeys();
  } else {
    const result = await sendCommand(action.command);
    if (!result.ok) {
      log(result.message);
      return;
    }
    if (action.command.path === '/__mock/offline') {
      state.offline = (JSON.parse(result.text) as { offline: boolean }).offline;
    }
    log(action.log);
  }
}

if (process.stdin.isTTY) {
  process.stdin.setRawMode(true);
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (key: string) => void handleKey(key));
} else {
  log('stdin is not a terminal, so single-key controls are off. Use "pnpm mock:tick".');
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
