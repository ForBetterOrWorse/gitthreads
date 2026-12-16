import { itemTime, type ListItem } from './select-items';

/** A span of local calendar days that groups a newest-first list. */
export type DateSection = 'today' | 'yesterday' | 'previous-7-days' | 'previous-30-days' | 'older';

export const DATE_SECTION_LABELS: Record<DateSection, string> = {
  today: 'Today',
  yesterday: 'Yesterday',
  'previous-7-days': 'Previous 7 days',
  'previous-30-days': 'Previous 30 days',
  older: 'Older',
};

/** Local midnight at the start of `date`'s day. */
export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

/** Local midnight `days` calendar days before `day`. Steps by calendar day, so a daylight saving change does not shift it. */
function daysBefore(day: Date, days: number): Date {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate() - days);
}

/** `today` is local midnight. A time later than now, from clock skew, still counts as today. */
function sectionOf(time: Date, today: Date): DateSection {
  if (time >= today) {
    return 'today';
  }
  if (time >= daysBefore(today, 1)) {
    return 'yesterday';
  }
  if (time >= daysBefore(today, 7)) {
    return 'previous-7-days';
  }
  if (time >= daysBefore(today, 30)) {
    return 'previous-30-days';
  }
  return 'older';
}

/**
 * For each time of a newest-first list, the section it opens, or `null` when it belongs to the section above it.
 * A time is the one its row shows, so the header always agrees with the row.
 */
export function sectionStartsOf(times: readonly (string | number)[], today: Date): (DateSection | null)[] {
  let previous: DateSection | null = null;
  return times.map((time) => {
    const section = sectionOf(new Date(time), today);
    if (section === previous) {
      return null;
    }
    previous = section;
    return section;
  });
}

export function sectionStarts(items: ListItem[], today: Date): (DateSection | null)[] {
  return sectionStartsOf(items.map(itemTime), today);
}
