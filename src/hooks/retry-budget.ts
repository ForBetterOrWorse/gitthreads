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
/** No computed wait starts from more than this, so GitHub's resume time is the only thing that makes a wait longer. */
const MAX_FLOOR_MS = 5 * MINUTE;

const SERVER_ERROR_AUTOMATIC_MS = [15 * SECOND, 30 * SECOND, 60 * SECOND];
const SERVER_ERROR_MANUAL_MS = [2 * MINUTE, 4 * MINUTE, 5 * MINUTE];
const RATE_LIMIT_AUTOMATIC_MS = [MINUTE, 2 * MINUTE, 4 * MINUTE];
const RATE_LIMIT_MANUAL_MS = [5 * MINUTE, 5 * MINUTE, 5 * MINUTE];
/** Automatic retries a read gets after a rate limit or a server error. */
export const AUTOMATIC_RETRIES = SERVER_ERROR_AUTOMATIC_MS.length;
/** After this many failures a read offers Open on GitHub in place of Try again. `other` has no automatic retries, so its three presses are failures 2 to 4. */
const OTHER_USED_UP_AT = 4;
const DELETE_BRANCH_USED_UP_AT = 3;
const DELETE_BRANCH_SERVER_ERROR_MS = [15 * SECOND, 30 * SECOND];

/** Spreads a wait by 0.8 to 1.2 times, so clients that failed together do not retry together. */
export function jittered(waitMs: number, random: RandomSource): number {
  return waitMs * (0.8 + 0.4 * random());
}

function waitFromFloor(floorMs: number, resumeAt: number | null, now: number, random: RandomSource): number {
  const own = now + jittered(Math.min(floorMs, MAX_FLOOR_MS), random);
  if (resumeAt === null) {
    return own;
  }
  // Jitter only ever adds to GitHub's time, so a retry never lands before it.
  const untilResume = Math.max(0, resumeAt - now);
  return Math.max(now + untilResume * Math.max(1, jittered(1, random)), own);
}

/**
 * The schedule for a GitHub read after its `failures`-th failure (the first load is try 1): three automatic
 * retries, then three tries by the reader at growing waits, then used up. `resumeAt` is GitHub's reset time
 * for a rate limit.
 */
export function fetchStep(kind: Exclude<RetryKind, 'offline'>, failures: number, resumeAt: number | null, now: number, random: RandomSource = Math.random): RetryStep {
  if (kind === 'other') {
    return { nextTryAt: null, automatic: false, usedUp: failures >= OTHER_USED_UP_AT };
  }
  const automaticWaits = kind === 'serverError' ? SERVER_ERROR_AUTOMATIC_MS : RATE_LIMIT_AUTOMATIC_MS;
  const manualWaits = kind === 'serverError' ? SERVER_ERROR_MANUAL_MS : RATE_LIMIT_MANUAL_MS;
  const resume = kind === 'rateLimited' ? resumeAt : null;
  if (failures <= automaticWaits.length) {
    return { nextTryAt: waitFromFloor(automaticWaits[failures - 1], resume, now, random), automatic: true, usedUp: false };
  }
  const manualIndex = failures - automaticWaits.length - 1;
  if (manualIndex < manualWaits.length) {
    return { nextTryAt: waitFromFloor(manualWaits[manualIndex], resume, now, random), automatic: false, usedUp: false };
  }
  return { nextTryAt: null, automatic: false, usedUp: true };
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
