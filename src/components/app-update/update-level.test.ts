import { describe, expect, it } from 'vitest';
import { msUntilNextLevel, updateLevel } from './update-level';

const SINCE = '2026-12-01T09:00:00Z';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function after(ms: number): Date {
  return new Date(Date.parse(SINCE) + ms);
}

describe('updateLevel', () => {
  it.each([
    { waited: 'no time', now: after(0), level: 'ready', untilNext: 7 * DAY },
    { waited: 'just under 7 days', now: after(7 * DAY - 1), level: 'ready', untilNext: 1 },
    { waited: 'exactly 7 days', now: after(7 * DAY), level: 'soon', untilNext: 7 * DAY },
    { waited: '13 days', now: after(13 * DAY), level: 'soon', untilNext: DAY },
    { waited: 'exactly 14 days', now: after(14 * DAY), level: 'urgent', untilNext: null },
    { waited: '30 days', now: after(30 * DAY), level: 'urgent', untilNext: null },
    { waited: 'a negative time (clock set back)', now: after(-3 * DAY), level: 'ready', untilNext: 7 * DAY },
  ])('should be $level with $untilNext ms to the next level after $waited', ({ now, level, untilNext }) => {
    expect(updateLevel(SINCE, now)).toBe(level);
    expect(msUntilNextLevel(SINCE, now)).toBe(untilNext);
  });
});
