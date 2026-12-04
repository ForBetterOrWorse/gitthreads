import { describe, expect, it } from 'vitest';
import type { Check } from '../../ipc/bindings/Check';
import { categoryOf, checkLabel, compactDuration, countsLine, groupChecks, resultText, summaryHeading } from './pr-checks-groups';

function check(overrides: Partial<Check> = {}): Check {
  return { name: 'lint', workflowName: 'CI', event: 'pull_request', status: 'completed', conclusion: 'success', startedAt: null, completedAt: null, url: null, isRequired: false, ...overrides };
}

const fixture: Check[] = [
  check({ name: 'ok-1', conclusion: 'success' }),
  check({ name: 'skip', conclusion: 'skipped' }),
  check({ name: 'running', status: 'inProgress', conclusion: null }),
  check({ name: 'cancel', conclusion: 'cancelled' }),
  check({ name: 'ok-2', conclusion: 'success' }),
  check({ name: 'boom', conclusion: 'failure' }),
];

describe('groupChecks', () => {
  it('should order groups failing, pending, skipped, successful and put a cancelled check in failing', () => {
    const groups = groupChecks(fixture);

    expect(groups.map((group) => group.id)).toEqual(['failing', 'pending', 'skipped', 'successful']);
    expect(groups[0].checks.map((item) => item.name)).toEqual(['cancel', 'boom']);
    expect(groups.map((group) => group.title)).toEqual(['2 failing checks', '1 in progress check', '1 skipped check', '2 successful checks']);
  });

  it('should leave out empty groups', () => {
    expect(groupChecks([check()]).map((group) => group.id)).toEqual(['successful']);
  });

  it.each(['failure', 'timedOut', 'startupFailure', 'actionRequired'] as const)('should count a %s conclusion as failing', (conclusion) => {
    expect(categoryOf(check({ conclusion }))).toBe('failing');
  });

  it.each(['queued', 'waiting', 'pending', 'requested', 'inProgress'] as const)('should count a %s check as in progress whatever its conclusion', (status) => {
    expect(categoryOf(check({ status, conclusion: null }))).toBe('inProgress');
  });
});

describe('countsLine', () => {
  it.each([
    [[check({ conclusion: 'cancelled' }), ...Array.from({ length: 4 }, () => check())], '1 cancelled, 4 successful checks'],
    [[check({ conclusion: 'failure' }), check({ conclusion: 'skipped' }), check({ conclusion: 'skipped' }), ...Array.from({ length: 5 }, () => check())], '1 failing, 2 skipped, 5 successful checks'],
    [[check()], '1 successful check'],
    [[check({ status: 'queued', conclusion: null }), check({ conclusion: 'neutral' })], '1 in progress, 1 neutral checks'],
  ])('should write %#', (checks, expected) => {
    expect(countsLine(checks)).toBe(expected);
  });
});

describe('summaryHeading', () => {
  it('should say all passed for a success rollup', () => {
    expect(summaryHeading('success', [check()])).toBe('All checks have passed');
  });

  it('should say not successful when a failing check is not cancelled', () => {
    expect(summaryHeading('failure', [check({ conclusion: 'cancelled' }), check({ conclusion: 'timedOut' })])).toBe('Some checks were not successful');
  });

  it.each([
    ['pending', [check({ status: 'inProgress', conclusion: null }), check()]],
    ['failure', [check({ conclusion: 'cancelled' }), check()]],
  ] as const)('should say checks have not completed for a %s rollup with only pending or cancelled checks', (state, checks) => {
    expect(summaryHeading(state, [...checks])).toBe("Some checks haven't completed yet");
  });
});

describe('compactDuration', () => {
  const start = '2026-06-01T12:00:00Z';
  it.each([
    ['2026-06-01T12:00:59Z', '59s'],
    ['2026-06-01T12:01:00Z', '1m'],
    ['2026-06-01T12:08:30Z', '8m'],
    ['2026-06-01T13:00:00Z', '1h'],
    ['2026-06-01T11:59:00Z', null],
  ])('should turn %s into %s', (end, expected) => {
    expect(compactDuration(start, end)).toBe(expected);
  });

  it('should be null when a time is missing', () => {
    expect(compactDuration(start, null)).toBeNull();
    expect(compactDuration(null, start)).toBeNull();
  });
});

describe('checkLabel', () => {
  it.each([
    [{}, 'CI / lint (pull_request)'],
    [{ workflowName: null, event: null }, 'lint'],
    [{ workflowName: null }, 'lint (pull_request)'],
  ])('should build %j', (overrides, expected) => {
    expect(checkLabel(check(overrides))).toBe(expected);
  });
});

describe('resultText', () => {
  it('should add the duration after the outcome', () => {
    const times = { startedAt: '2026-06-01T12:00:00Z', completedAt: '2026-06-01T12:00:59Z' };

    expect(resultText(check({ conclusion: 'cancelled', ...times }))).toBe('Cancelled after 59s');
    expect(resultText(check({ conclusion: 'success', ...times }))).toBe('Successful in 59s');
    expect(resultText(check({ conclusion: 'failure' }))).toBe('Failing');
  });
});
