import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkCustomTime, latestReminderTime, reminderPresets } from './reminder-times';

describe('reminder times', () => {
  beforeEach(() => {
    vi.stubEnv('TZ', 'America/New_York');
    // Fails here, not in every case below, if the test runner ignores the time zone.
    if (new Date('2026-01-15T12:00:00Z').getHours() !== 7) {
      throw new Error('The time zone stub did not take effect.');
    }
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  // New York is UTC-5 in winter and UTC-4 in summer, which starts on March 8, 2026.
  it.each([
    { case: 'an ordinary Wednesday', now: '2026-01-14T15:00:00Z', laterToday: '2026-01-14T18:00:00Z', tomorrow: '2026-01-15T14:00:00Z', nextWeek: '2026-01-19T14:00:00Z' },
    { case: 'late in the evening', now: '2026-01-15T03:30:00Z', tomorrow: '2026-01-15T14:00:00Z', nextWeek: '2026-01-19T14:00:00Z' },
    { case: 'a Sunday', now: '2026-01-18T15:00:00Z', laterToday: '2026-01-18T18:00:00Z', tomorrow: '2026-01-19T14:00:00Z' },
    { case: 'a Monday', now: '2026-01-19T15:00:00Z', laterToday: '2026-01-19T18:00:00Z', tomorrow: '2026-01-20T14:00:00Z', nextWeek: '2026-01-26T14:00:00Z' },
    { case: 'the day before clocks go forward', now: '2026-03-07T15:00:00Z', laterToday: '2026-03-07T18:00:00Z', tomorrow: '2026-03-08T13:00:00Z', nextWeek: '2026-03-09T13:00:00Z' },
  ])('should offer the presets of $case', ({ now, laterToday, tomorrow, nextWeek }) => {
    const offered = Object.fromEntries(reminderPresets(new Date(now)).map(({ id, time }) => [id, time.toISOString().replace('.000Z', 'Z')]));

    expect(offered).toEqual({ ...(laterToday && { laterToday }), tomorrow, ...(nextWeek && { nextWeek }) });
  });

  it.each([
    { now: '2026-11-16T07:00:00Z', latest: '2027-02-16T07:00:00.000Z' },
    { now: '2026-11-30T07:00:00Z', latest: '2027-02-28T07:00:00.000Z' },
  ])('should allow a time up to $latest from $now', ({ now, latest }) => {
    expect(latestReminderTime(new Date(now)).toISOString()).toBe(latest);
  });

  // 07:00 UTC is 2:00 AM in New York, and the latest allowed time, February 16 at 07:00 UTC, is 2:00 AM there too.
  it.each([
    { value: '', result: { problem: 'empty' } },
    { value: '2026-11-15T09:00', result: { problem: 'passedDate' } },
    { value: '2026-11-16T02:00', result: { problem: 'passedTime' } },
    { value: '2027-02-16T02:01', result: { problem: 'lateTime' } },
    { value: '2027-02-17T01:00', result: { problem: 'lateDate' } },
    { value: '20266-02-01T08:30', result: { problem: 'lateDate' } },
    { value: '2027-02-16T02:00', result: { time: new Date('2027-02-16T07:00:00Z') } },
  ])('should check the custom value "$value"', ({ value, result }) => {
    expect(checkCustomTime(value, new Date('2026-11-16T07:00:00Z'))).toEqual(result);
  });
});
