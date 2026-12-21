import type { Thread } from '../ipc/bindings/Thread';
import type { ThreadCheckStatus } from '../ipc/bindings/ThreadCheckStatus';

/** The check status to show for a thread. The list marks a row Done before the database catches up, so a Done thread can still carry one. */
export function shownCheckStatus(thread: Thread): ThreadCheckStatus | null {
  return thread.isDone ? null : thread.checkStatus;
}
