import { CalendarDateTime } from '@internationalized/date';

/** The times the reminder dialog offers, and the check of a time the user types, all from a given "now" in the user's time zone. */

export type PresetId = 'laterToday' | 'tomorrow' | 'nextWeek';

export type ReminderPreset = { id: PresetId; time: Date };

const HOUR_MS = 60 * 60 * 1000;
const MORNING_HOUR = 9;
const MONTHS_AHEAD = 3;
const CUSTOM_DAYS_AHEAD = 3;

// Days are counted on the local calendar, so 9:00 AM stays 9:00 AM across a daylight saving change.
function morningAfter(now: Date, days: number): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, MORNING_HOUR);
}

/** What the custom field starts at, in local time. */
export function defaultCustomTime(now: Date): CalendarDateTime {
  const time = morningAfter(now, CUSTOM_DAYS_AHEAD);
  return new CalendarDateTime(time.getFullYear(), time.getMonth() + 1, time.getDate(), time.getHours());
}

/** The time a preset stands for, whether or not it is on offer at `now`. */
export function presetTime(id: PresetId, now: Date): Date {
  switch (id) {
    case 'laterToday':
      return new Date(now.getTime() + 3 * HOUR_MS);
    case 'tomorrow':
      return morningAfter(now, 1);
    case 'nextWeek':
      // The next Monday, which on a Monday is seven days later.
      return morningAfter(now, (8 - now.getDay()) % 7 || 7);
  }
}

/** Later today is left out once it falls on another day, and Next week on a Sunday, when it is the same time as Tomorrow. */
export function reminderPresets(now: Date): ReminderPreset[] {
  const ids: PresetId[] = ['laterToday', 'tomorrow', 'nextWeek'];
  const offered = ids.filter((id) => {
    if (id === 'laterToday') {
      return presetTime(id, now).getDate() === now.getDate();
    }
    return id !== 'nextWeek' || now.getDay() !== 0;
  });
  return offered.map((id) => ({ id, time: presetTime(id, now) }));
}

/** Rust's limit: 3 calendar months ahead in UTC, clamped to the end of a shorter month. Floored to the minute, which is as fine as the field gets. */
export function latestReminderTime(now: Date): Date {
  const latest = new Date(now);
  const month = now.getUTCMonth() + MONTHS_AHEAD;
  // Day 0 of the month after is the last day of the month.
  const lastDay = new Date(Date.UTC(now.getUTCFullYear(), month + 1, 0)).getUTCDate();
  latest.setUTCFullYear(now.getUTCFullYear(), month, Math.min(now.getUTCDate(), lastDay));
  latest.setUTCSeconds(0, 0);
  return latest;
}

/** Which part of the field to change: the date when the day itself is out of range, the time when only the time of day is. */
export type CustomTimeProblem = 'empty' | 'passedDate' | 'passedTime' | 'lateDate' | 'lateTime';

function isSameDay(a: Date, b: Date): boolean {
  return a.toDateString() === b.toDateString();
}

/** Checks a local time such as `2026-02-01T08:30`, or an empty string when the user left a part blank. */
export function checkCustomTime(value: string, now: Date): { time: Date } | { problem: CustomTimeProblem } {
  if (value === '') {
    return { problem: 'empty' };
  }
  const time = new Date(value);
  if (time <= now) {
    return { problem: isSameDay(time, now) ? 'passedTime' : 'passedDate' };
  }
  const latest = latestReminderTime(now);
  if (time <= latest) {
    return { time };
  }
  return { problem: isSameDay(time, latest) ? 'lateTime' : 'lateDate' };
}
