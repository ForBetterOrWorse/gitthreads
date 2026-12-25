import type { Thread } from '../ipc/bindings/Thread';
import type { ThreadReminder } from '../ipc/bindings/ThreadReminder';

export type ReminderState = 'due' | 'upcoming' | 'opened';

/**
 * `due`: the time passed and the user hasn't opened the thread since. `opened`: the user has, and the reminder is removed at
 * `leavesAt`. `upcoming`: the time is still ahead.
 */
export function reminderState({ isDue, leavesAt }: ThreadReminder): ReminderState {
  if (isDue) {
    return 'due';
  }
  return leavesAt === null ? 'upcoming' : 'opened';
}

/** The reminder still ahead, or `null`. One that already went off counts as none wherever the user sets reminders, because nothing is left to change. */
export function upcomingReminder({ reminder }: Thread): ThreadReminder | null {
  return reminder !== null && reminderState(reminder) === 'upcoming' ? reminder : null;
}

export function hasReminder(threads: Thread[]): boolean {
  return threads.some((thread) => thread.reminder !== null);
}
