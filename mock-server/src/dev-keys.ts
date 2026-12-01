import type { Command } from './control-client';

export interface KeyState {
  offline: boolean;
}

export type KeyAction = { kind: 'send'; command: Command; log: string } | { kind: 'help' } | { kind: 'quit' } | { kind: 'unknown' };

interface KeyBinding {
  keys: string;
  label: string;
}

export const KEY_BINDINGS: KeyBinding[] = [
  { keys: 'n', label: 'new issue' },
  { keys: 'p', label: 'new pull request' },
  { keys: 'm', label: 'mention' },
  { keys: 't', label: 'team mention' },
  { keys: 'a', label: 'approval' },
  { keys: 'o', label: 'toggle offline' },
  { keys: 'r', label: 'rate-limited scenario' },
  { keys: 'x', label: 'auth-revoked scenario' },
  { keys: '0', label: 'clear scenario' },
  { keys: '?', label: 'show this list' },
  { keys: 'Ctrl+C', label: 'quit' },
];

const TICK_KEYS: Record<string, string> = { n: 'new', p: 'new-pr', m: 'mention', t: 'team-mention', a: 'approval' };
const SCENARIO_KEYS: Record<string, string> = { r: 'rate-limited', x: 'auth-revoked', 0: 'none' };

/** Maps one raw stdin chunk to what the launcher should do. `o` flips the offline state it was given. */
export function resolveKey(key: string, { offline }: KeyState): KeyAction {
  if (key === '\u0003') {
    return { kind: 'quit' };
  }
  if (key === '?') {
    return { kind: 'help' };
  }
  if (key === 'o') {
    return { kind: 'send', command: { path: '/__mock/offline', body: { on: !offline } }, log: `offline ${offline ? 'off' : 'on'}` };
  }
  const tick = TICK_KEYS[key];
  if (tick) {
    return { kind: 'send', command: { path: '/__mock/tick', body: { kind: tick } }, log: `tick: ${tick}` };
  }
  const scenario = SCENARIO_KEYS[key];
  if (scenario) {
    return { kind: 'send', command: { path: '/__mock/scenario', body: { name: scenario } }, log: `scenario: ${scenario}` };
  }
  return { kind: 'unknown' };
}

export function formatKeyList(): string {
  const lines = KEY_BINDINGS.map(({ keys, label }) => `${keys.padEnd(6)} ${label}`);
  const width = Math.max(...lines.map((line) => line.length)) + 2;
  const edge = '─'.repeat(width);
  return [`┌${edge}┐`, ...lines.map((line) => `│ ${line.padEnd(width - 1)}│`), `└${edge}┘`].join('\n');
}
