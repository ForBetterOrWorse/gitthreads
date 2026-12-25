import { describe, expect, it } from 'vitest';
import type { ThreadReminder } from '../../ipc/bindings/ThreadReminder';
import { formatTime } from '../app-shell/format-time';
import { reminderText } from './reminder-text';

// Local times, so the calendar days are the same in every time zone.
const at = (day: number, hour: number) => new Date(2026, 5, day, hour).toISOString();
const today = new Date(2026, 5, 10).getTime();
const time = (day: number) => formatTime(at(day, 9));

const upcoming = (day: number): ThreadReminder => ({ dueAt: at(day, 9), isDue: false, leavesAt: null });
const opened = (day: number, hour: number): ThreadReminder => ({ dueAt: at(1, 9), isDue: false, leavesAt: at(day, hour) });

describe('reminderText', () => {
  it.each<[string, ThreadReminder, string]>([
    ['a due reminder', { dueAt: at(9, 9), isDue: true, leavesAt: null }, 'Reminder due'],
    ['an upcoming one later today', upcoming(10), `Today, ${time(10)}`],
    ['an upcoming one just past midnight', upcoming(11), `Tomorrow, ${time(11)}`],
    ['an upcoming one further off', upcoming(15), `${new Date(2026, 5, 15).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}, ${time(15)}`],
    ['an opened one, counting calendar days', opened(17, 1), 'Past due, clears in 7 days'],
    ['an opened one that clears just past midnight', opened(11, 0), 'Past due, clears tomorrow'],
    ['an opened one that clears today', opened(10, 23), 'Past due, clears today'],
    ['an opened one whose removal is late', opened(9, 23), 'Past due, clears today'],
  ])('should say when for %s', (_, reminder, expected) => {
    expect(reminderText(reminder, today)).toBe(expected);
  });
});
