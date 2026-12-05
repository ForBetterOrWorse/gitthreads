import { beforeEach, describe, expect, it } from 'vitest';
import { clearBudget, deleteBranchStep, fetchStep, readBudget, recordFailure, resetRetryBudgets } from './retry-budget';

const NOW = Date.parse('2026-11-23T15:00:00Z');
const SECOND = 1_000;
const MINUTE = 60 * SECOND;

describe('fetchStep', () => {
  it.each([
    ['at the shortest', 0, 0.8],
    ['at the longest', 0.999999, 1.2],
  ])('should spread the wait %s of the jitter range', (_label, random, factor) => {
    const step = fetchStep('serverError', 1, null, NOW, () => random);

    expect((step.nextTryAt as number) - NOW).toBeCloseTo(15 * SECOND * factor, -1);
  });

  it.each([0, 0.999999])('should retry a rate limit exactly when the gate lets requests through, whatever the jitter (%s)', (random) => {
    const resumeAt = NOW + 10 * MINUTE;

    expect(fetchStep('rateLimited', 4, resumeAt, NOW, () => random).nextTryAt).toBe(resumeAt);
  });

  it.each(['serverError', 'rateLimited'] as const)('should retry a %s on its own six times, then be used up', (kind) => {
    for (let failures = 1; failures <= 6; failures++) {
      expect(fetchStep(kind, failures, NOW + MINUTE, NOW, () => 0.5)).toMatchObject({ automatic: true, usedUp: false });
    }

    expect(fetchStep(kind, 7, NOW + MINUTE, NOW, () => 0.5)).toEqual({ nextTryAt: null, automatic: false, usedUp: true });
  });

  it('should leave other errors to the reader and be used up after three presses', () => {
    expect(fetchStep('other', 3, null, NOW)).toEqual({ nextTryAt: null, automatic: false, usedUp: false });
    expect(fetchStep('other', 4, null, NOW)).toEqual({ nextTryAt: null, automatic: false, usedUp: true });
  });

  it('should keep the floor at five minutes however many failures', () => {
    const step = fetchStep('serverError', 6, null, NOW, () => 0.5);

    expect(step.nextTryAt).toBe(NOW + 5 * MINUTE);
  });
});

describe('deleteBranchStep', () => {
  it.each([
    ['serverError', 1, 15 * SECOND],
    ['serverError', 2, 30 * SECOND],
    ['rateLimited', 1, 10 * MINUTE],
    ['rateLimited', 2, 10 * MINUTE],
    ['offline', 1, null],
    ['other', 2, null],
  ] as const)('should wait after %s failure %i', (kind, failures, wait) => {
    const step = deleteBranchStep(kind, failures, NOW + 10 * MINUTE, NOW, () => 0.5);

    expect(step.nextTryAt).toBe(wait === null ? null : NOW + wait);
    expect(step.usedUp).toBe(false);
  });

  it.each(['serverError', 'rateLimited', 'offline', 'other'] as const)('should be used up after the third %s failure', (kind) => {
    expect(deleteBranchStep(kind, 3, NOW + MINUTE, NOW, () => 0.5)).toEqual({ nextTryAt: null, automatic: false, usedUp: true });
  });
});

describe('budget store', () => {
  beforeEach(() => resetRetryBudgets());

  it('should count failures per name and key', () => {
    const schedule = (failures: number) => deleteBranchStep('offline', failures, null, NOW);
    recordFailure('deleteBranch', 't1', schedule, undefined, NOW);
    recordFailure('deleteBranch', 't1', schedule, undefined, NOW);
    recordFailure('deleteBranch', 't2', schedule, undefined, NOW);

    expect(readBudget('deleteBranch', 't1', NOW)?.failures).toBe(2);
    expect(readBudget('deleteBranch', 't2', NOW)?.failures).toBe(1);
    expect(readBudget('conversation', 't1', NOW)).toBeNull();
  });

  it('should drop an entry thirty minutes after its last failure and count from one again', () => {
    const schedule = (failures: number) => deleteBranchStep('offline', failures, null, NOW);
    recordFailure('deleteBranch', 't1', schedule, undefined, NOW);

    expect(readBudget('deleteBranch', 't1', NOW + 30 * MINUTE)).not.toBeNull();
    expect(readBudget('deleteBranch', 't1', NOW + 30 * MINUTE + 1)).toBeNull();
    expect(recordFailure('deleteBranch', 't1', schedule, undefined, NOW + 31 * MINUTE).failures).toBe(1);
  });

  it('should clear an entry', () => {
    recordFailure('deleteBranch', 't1', (failures) => deleteBranchStep('offline', failures, null, NOW), undefined, NOW);

    clearBudget('deleteBranch', 't1');

    expect(readBudget('deleteBranch', 't1', NOW)).toBeNull();
  });
});
