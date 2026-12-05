export type RetryKind = 'serverError' | 'rateLimited' | 'other' | 'offline';
/** Returns a number in `[0, 1)`, like `Math.random`. Tests pass a fixed one to pin the jitter. */
export type RandomSource = () => number;

/** What happens after a failure: when the next try may go out, whether it goes out on its own, and whether the budget has run out. */
export type RetryStep = { nextTryAt: number | null; automatic: boolean; usedUp: boolean };

export type BudgetEntry<Detail = unknown> = RetryStep & {
  failures: number;
  lastFailureAt: number;
  /** What the caller needs to show the failure again after a thread switch, such as the error. */
  detail: Detail;
};

/** An entry whose last failure is older than this counts as empty, so a thread opened much later starts fresh. */
export const BUDGET_EXPIRY_MS = 30 * 60_000;

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

/** The waits before each automatic retry after a server error. Once they run out, the read offers Open on GitHub. */
const SERVER_ERROR_WAITS_MS = [15 * SECOND, 30 * SECOND, MINUTE, 2 * MINUTE, 4 * MINUTE, 5 * MINUTE];
/** Automatic retries after a rate limit. Each waits for the time the Rust rate-limit gate gave, which already holds the backoff and jitter. */
const RATE_LIMIT_RETRIES = 6;
/** After this many failures a read offers Open on GitHub in place of Try again. `other` is never retried automatically, so its three presses are failures 2 to 4. */
const OTHER_USED_UP_AT = 4;
const DELETE_BRANCH_USED_UP_AT = 3;
const DELETE_BRANCH_SERVER_ERROR_MS = [15 * SECOND, 30 * SECOND];

/** Spreads a wait by 0.8 to 1.2 times, so clients that failed together do not retry together. */
export function jittered(waitMs: number, random: RandomSource): number {
  return waitMs * (0.8 + 0.4 * random());
}

/**
 * The schedule for a GitHub read after its `failures`-th failure (the first load is try 1). A rate limit or a
 * server error is retried automatically until the retries run out, then used up. `other` waits for the reader's
 * Try again. A rate limit retries at `resumeAt`, the time the app-wide gate holds every request until, so the
 * retry and the app banner share one clock.
 */
export function fetchStep(kind: Exclude<RetryKind, 'offline'>, failures: number, resumeAt: number | null, now: number, random: RandomSource = Math.random): RetryStep {
  if (kind === 'other') {
    return { nextTryAt: null, automatic: false, usedUp: failures >= OTHER_USED_UP_AT };
  }
  const retries = kind === 'serverError' ? SERVER_ERROR_WAITS_MS.length : RATE_LIMIT_RETRIES;
  if (failures > retries) {
    return { nextTryAt: null, automatic: false, usedUp: true };
  }
  if (kind === 'rateLimited') {
    if (resumeAt === null) {
      throw new Error('A rate limit always carries the time the gate holds requests until.');
    }
    return { nextTryAt: resumeAt, automatic: true, usedUp: false };
  }
  return { nextTryAt: now + jittered(SERVER_ERROR_WAITS_MS[failures - 1], random), automatic: true, usedUp: false };
}

/**
 * The schedule for Delete branch after its `failures`-th failed press. Every failed press counts, offline
 * included. A server error waits 15 s, then 30 s. A rate limit waits for GitHub's reset. After the third failure it is used up.
 */
export function deleteBranchStep(kind: RetryKind, failures: number, resumeAt: number | null, now: number, random: RandomSource = Math.random): RetryStep {
  if (failures >= DELETE_BRANCH_USED_UP_AT) {
    return { nextTryAt: null, automatic: false, usedUp: true };
  }
  if (kind === 'serverError') {
    return { nextTryAt: now + jittered(DELETE_BRANCH_SERVER_ERROR_MS[failures - 1], random), automatic: false, usedUp: false };
  }
  return { nextTryAt: kind === 'rateLimited' ? resumeAt : null, automatic: false, usedUp: false };
}

const budgets = new Map<string, BudgetEntry>();

function idOf(name: string, key: string): string {
  return `${name}:${key}`;
}

/** The entry for `name` and `key`, or `null` when there is none or its last failure is older than `BUDGET_EXPIRY_MS` (the entry is dropped then). */
export function readBudget<Detail = unknown>(name: string, key: string, now: number): BudgetEntry<Detail> | null {
  const id = idOf(name, key);
  const entry = budgets.get(id);
  if (entry === undefined) {
    return null;
  }
  if (now - entry.lastFailureAt > BUDGET_EXPIRY_MS) {
    budgets.delete(id);
    return null;
  }
  return entry as BudgetEntry<Detail>;
}

/** Counts one more failure and stores the step that `schedule` returns for the new count. */
export function recordFailure<Detail>(name: string, key: string, schedule: (failures: number) => RetryStep, detail: Detail, now: number): BudgetEntry<Detail> {
  const failures = (readBudget(name, key, now)?.failures ?? 0) + 1;
  const entry: BudgetEntry<Detail> = { ...schedule(failures), failures, lastFailureAt: now, detail };
  budgets.set(idOf(name, key), entry);
  return entry;
}

/** A success clears the count. */
export function clearBudget(name: string, key: string): void {
  budgets.delete(idOf(name, key));
}

/** Whether a try is still waiting for its time. */
export function isWaiting(entry: BudgetEntry | null, now: number): boolean {
  return entry !== null && entry.nextTryAt !== null && entry.nextTryAt > now;
}

export function resetRetryBudgets(): void {
  budgets.clear();
}
