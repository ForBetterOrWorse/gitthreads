import type { Check } from '../../ipc/bindings/Check';
import type { CheckRollupState } from '../../ipc/bindings/CheckRollupState';

export type CheckCategory = 'failing' | 'cancelled' | 'inProgress' | 'expected' | 'skipped' | 'neutral' | 'successful';

/** The order categories appear in the counts line and the list, failures first. */
const CATEGORY_ORDER: readonly CheckCategory[] = ['failing', 'cancelled', 'inProgress', 'expected', 'skipped', 'neutral', 'successful'];

const CATEGORY_WORD: Record<CheckCategory, string> = {
  failing: 'failing',
  cancelled: 'cancelled',
  inProgress: 'in progress',
  expected: 'expected',
  skipped: 'skipped',
  neutral: 'neutral',
  successful: 'successful',
};

export function categoryOf(check: Check): CheckCategory {
  if (check.status === 'expected') {
    return 'expected';
  }
  if (check.status !== 'completed') {
    return 'inProgress';
  }
  switch (check.conclusion) {
    case 'failure':
    case 'timedOut':
    case 'startupFailure':
    case 'actionRequired':
      return 'failing';
    case 'cancelled':
      return 'cancelled';
    case 'skipped':
      return 'skipped';
    case 'success':
      return 'successful';
    default:
      return 'neutral';
  }
}

/** Failures first, so one is never buried under passing checks. Checks in the same category keep GitHub's order. */
export function inDisplayOrder(checks: Check[]): Check[] {
  return [...checks].sort((a, b) => CATEGORY_ORDER.indexOf(categoryOf(a)) - CATEGORY_ORDER.indexOf(categoryOf(b)));
}

function categoryCounts(checks: Check[]): { category: CheckCategory; count: number }[] {
  return CATEGORY_ORDER.flatMap((category) => {
    const count = checks.filter((check) => categoryOf(check) === category).length;
    return count === 0 ? [] : [{ category, count }];
  });
}

/** "1 cancelled, 4 successful checks". */
export function countsLine(checks: Check[]): string {
  const parts = categoryCounts(checks).map(({ category, count }) => `${count} ${CATEGORY_WORD[category]}`);
  return `${parts.join(', ')} ${checks.length === 1 ? 'check' : 'checks'}`;
}

export type OverallResult = 'passed' | 'failing' | 'pending';

/** GitHub's rollup decides a pass, but it leaves out required checks that haven't reported. Any failure other than a cancellation is failing. Anything else is still waiting on checks. */
export function overallResult(state: CheckRollupState | null, checks: Check[]): OverallResult {
  if (state === 'success' && !checks.some((check) => categoryOf(check) === 'expected')) {
    return 'passed';
  }
  return checks.some((check) => categoryOf(check) === 'failing') ? 'failing' : 'pending';
}

const SUMMARY_HEADING: Record<OverallResult, string> = {
  passed: 'All checks have passed',
  failing: 'Some checks were not successful',
  pending: "Some checks haven't completed yet",
};

export function summaryHeading(result: OverallResult): string {
  return SUMMARY_HEADING[result];
}

/** "59s", "1m", "1h": the largest whole unit. `null` when a time is missing or the end is before the start. */
export function compactDuration(startedAt: string | null, completedAt: string | null): string | null {
  if (startedAt === null || completedAt === null) {
    return null;
  }
  const seconds = Math.round((Date.parse(completedAt) - Date.parse(startedAt)) / 1000);
  if (!(seconds >= 0)) {
    return null;
  }
  if (seconds < 60) {
    return `${seconds}s`;
  }
  if (seconds < 3600) {
    return `${Math.floor(seconds / 60)}m`;
  }
  return `${Math.floor(seconds / 3600)}h`;
}

/** `<workflow> / <name> (<event>)`, dropping the parts a check doesn't have. */
export function checkLabel(check: Check): string {
  const base = check.workflowName === null ? check.name : `${check.workflowName} / ${check.name}`;
  return check.event === null ? base : `${base} (${check.event})`;
}

function withDuration(word: string, joiner: string, check: Check): string {
  const duration = compactDuration(check.startedAt, check.completedAt);
  return duration === null ? word : `${word} ${joiner} ${duration}`;
}

/** "Successful in 10s", "Failing after 2m", "In progress". */
export function resultText(check: Check): string {
  if (check.status !== 'completed') {
    switch (check.status) {
      case 'expected':
        return 'Expected — Waiting for status to be reported';
      case 'inProgress':
        return 'In progress';
      case 'queued':
        return 'Queued';
      case 'waiting':
        return 'Waiting';
      default:
        return 'Pending';
    }
  }
  switch (check.conclusion) {
    case 'success':
      return withDuration('Successful', 'in', check);
    case 'failure':
      return withDuration('Failing', 'after', check);
    case 'timedOut':
      return withDuration('Timed out', 'after', check);
    case 'cancelled':
      return withDuration('Cancelled', 'after', check);
    case 'startupFailure':
      return 'Failed at startup';
    case 'actionRequired':
      return 'Action required';
    case 'skipped':
      return 'Skipped';
    default:
      return 'Neutral';
  }
}
