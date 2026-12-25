import { startOfDay } from '../../inbox/date-sections';
import { reminderState } from '../../inbox/reminder-state';
import type { ThreadReminder } from '../../ipc/bindings/ThreadReminder';
import { formatTime } from '../app-shell/format-time';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Calendar days in local time from `today`, a local midnight, to the day of `iso`. Rounded, because a daylight saving change makes a day longer or shorter than 24 hours. */
function daysUntil(iso: string, today: number): number {
  return Math.round((startOfDay(new Date(iso)).getTime() - today) / DAY_MS);
}

/** When an opened reminder is removed, which takes its thread out of Reminders. A removal that is running late still says today. */
function clearsWhen(leavesAt: string, today: number): string {
  const days = daysUntil(leavesAt, today);
  if (days <= 0) {
    return 'today';
  }
  return days === 1 ? 'tomorrow' : `in ${days} days`;
}

/** What a row in the Reminders list says about its reminder. Kept short, because it shares a line with the repository name. */
export function reminderText(reminder: ThreadReminder, today: number): string {
  switch (reminderState(reminder)) {
    case 'due':
      return 'Reminder due';
    case 'opened':
      return `Past due, clears ${clearsWhen(reminder.leavesAt as string, today)}`;
    case 'upcoming': {
      const days = daysUntil(reminder.dueAt, today);
      const date = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : new Date(reminder.dueAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      return `${date}, ${formatTime(reminder.dueAt)}`;
    }
  }
}
