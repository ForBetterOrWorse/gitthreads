import { emit } from '@tauri-apps/api/event';
import { mockIPC, mockWindows } from '@tauri-apps/api/mocks';
import type { Conversation } from '../ipc/bindings/Conversation';
import type { ConversationAnswer } from '../ipc/bindings/ConversationAnswer';
import type { CommandName, CommandTable } from '../ipc/commands';
import type { EventName, EventTable } from '../ipc/events';

type Handlers = {
  [K in CommandName]: (args: CommandTable[K]['args']) => CommandTable[K]['result'] | Promise<CommandTable[K]['result']>;
};

/** `fetch_conversation` may return a bare conversation, which the mock answers as a full one. A test of the `unchanged` answer returns it explicitly. */
export type CommandTableImpl = Omit<Handlers, 'fetch_conversation'> & {
  fetch_conversation: (args: CommandTable['fetch_conversation']['args']) => Conversation | ConversationAnswer | Promise<Conversation | ConversationAnswer>;
};

async function answerFetchConversation(result: Conversation | ConversationAnswer | Promise<Conversation | ConversationAnswer>): Promise<ConversationAnswer> {
  const settled = await result;
  return 'threadId' in settled ? { kind: 'full', conversation: settled } : settled;
}

/** Commands the UI calls on its own whose result no test reads. A test that checks them passes its own handler. */
const DEFAULT_HANDLERS: Partial<CommandTableImpl> = {
  first_screen_rendered: () => undefined,
  get_saved_view: () => null,
  set_window_hidden: () => undefined,
  set_your_prs_shown: () => undefined,
  set_zoom: () => undefined,
  fetch_pr_checks: () => ({ state: null, headRefOid: '0000000000000000000000000000000000000000', mergeConflicts: false, autoMerge: false, checks: [], totalCount: 0, checksUrl: '', conversationOutdated: false, stack: null }),
  fetch_thread_details: () => ({ reviewers: [], assignees: [], projects: null, milestone: null, linkedItems: [], branches: null }),
  fetch_comment_revisions: () => ({ revisions: [], hasOriginal: false }),
  get_app_update: () => ({ currentVersion: '0.1.0', ready: null }),
  get_auto_done_rules: () => [],
  check_auto_done_overlaps: () => [],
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
      return command === 'fetch_conversation' ? answerFetchConversation(handler(args) as Conversation | Promise<Conversation>) : handler(args);
    },
    { shouldMockEvents: true }
  );
}

export function emitMockEvent<N extends EventName>(name: N, payload: EventTable[N]): Promise<void> {
  return emit(name, payload);
}
