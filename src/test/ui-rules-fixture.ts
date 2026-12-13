import type { Thread } from '../ipc/bindings/Thread';
import type { Home } from '../inbox/home-of';
import fixture from './ui-rules-fixture.json';

/**
 * Threads and Rust's answers for them, written by the Rust test `should_match_the_ui_rules_fixture`. The UI tests check that the
 * UI's own rules give the same answers, so the UI and Rust (alerts, the app icon badge) can't drift apart.
 */
export const UI_RULES_FIXTURE = fixture as unknown as {
  threads: Thread[];
  /** The list that holds each thread that is not Done, by thread id. */
  homes: Record<string, Home>;
  /** The app icon badge's count. */
  inboxUnread: number;
};
