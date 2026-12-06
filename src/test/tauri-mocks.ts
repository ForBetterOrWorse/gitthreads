import { emit } from '@tauri-apps/api/event';
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import type { CommandName, CommandTable } from '../ipc/commands';
import type { EventName, EventTable } from '../ipc/events';

export type CommandTableImpl = {
  [K in CommandName]: (args: CommandTable[K]['args']) => CommandTable[K]['result'] | Promise<CommandTable[K]['result']>;
};

/** Commands the UI calls on its own whose result no test reads. A test that checks them passes its own handler. */
const DEFAULT_HANDLERS: Partial<CommandTableImpl> = {
  first_screen_rendered: () => undefined,
  fetch_pr_checks: () => ({ state: null, checks: [], totalCount: 0, checksUrl: '' }),
  get_app_update: () => ({ currentVersion: '0.1.0', ready: null }),
};

export function installTauriMocks(overrides: Partial<CommandTableImpl>): void {
  const table = { ...DEFAULT_HANDLERS, ...overrides };
  mockWindows('main');
  mockIPC(
    (command, args) => {
      if (command === 'plugin:window|is_focused' || command === 'plugin:window|is_minimized') {
        return false;
      }
      if (command === 'plugin:window|is_visible') {
        return true;
      }
      const handler = Object.prototype.hasOwnProperty.call(table, command) ? (table[command as CommandName] as ((args: unknown) => unknown) | undefined) : undefined;
      if (!handler) {
        throw new Error(`No mock installed for command "${command}"`);
      }
      return handler(args);
    },
    { shouldMockEvents: true }
  );
}

export function emitMockEvent<N extends EventName>(name: N, payload: EventTable[N]): Promise<void> {
  return emit(name, payload);
}
