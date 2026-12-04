import type { Check } from '../../ipc/bindings/Check';
import type { CheckRollupState } from '../../ipc/bindings/CheckRollupState';

export type CheckCategory = 'failing' | 'cancelled' | 'inProgress' | 'skipped' | 'neutral' | 'successful';
export type GroupId = 'failing' | 'pending' | 'skipped' | 'successful';

/** The order categories appear in the counts line and the status ring. A group's categories sit together. */
export const CATEGORY_ORDER: readonly CheckCategory[] = ['failing', 'cancelled', 'inProgress', 'skipped', 'neutral', 'successful'];

const CATEGORY_WORD: Record<CheckCategory, string> = {
  failing: 'failing',
  cancelled: 'cancelled',
  inProgress: 'in progress',
  skipped: 'skipped',
  neutral: 'neutral',
  successful: 'successful',
};

export function categoryOf(check: Check): CheckCategory {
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

function groupOf(category: CheckCategory): GroupId {
  switch (category) {
    case 'failing':
    case 'cancelled':
      return 'failing';
    case 'inProgress':
      return 'pending';
    case 'skipped':
    case 'neutral':
      return 'skipped';
    case 'successful':
      return 'successful';
  }
}

export type CheckGroup = { id: GroupId; title: string; checks: Check[] };

function groupTitle(id: GroupId, checks: Check[]): string {
  const noun = checks.length === 1 ? 'check' : 'checks';
  switch (id) {
    case 'failing':
      return `${checks.length} failing ${noun}`;
    case 'pending':
      return `${checks.length} in progress ${noun}`;
    case 'skipped':
      return `${checks.length} ${checks.every((check) => categoryOf(check) === 'neutral') ? 'neutral' : 'skipped'} ${noun}`;
    case 'successful':
      return `${checks.length} successful ${noun}`;
  }
}

const GROUP_ORDER: readonly GroupId[] = ['failing', 'pending', 'skipped', 'successful'];

/** The non-empty groups in GitHub's order, each keeping the checks' own order. */
export function groupChecks(checks: Check[]): CheckGroup[] {
  return GROUP_ORDER.flatMap((id) => {
    const members = checks.filter((check) => groupOf(categoryOf(check)) === id);
    return members.length === 0 ? [] : [{ id, title: groupTitle(id, members), checks: members }];
  });
}

export function categoryCounts(checks: Check[]): { category: CheckCategory; count: number }[] {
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

/** A passing rollup says so. Any failure other than a cancellation is unsuccessful. Anything else is still waiting on checks. */
export function summaryHeading(state: CheckRollupState | null, checks: Check[]): string {
  if (state === 'success') {
    return 'All checks have passed';
  }
  if (checks.some((check) => categoryOf(check) === 'failing')) {
    return 'Some checks were not successful';
  }
  return "Some checks haven't completed yet";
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
