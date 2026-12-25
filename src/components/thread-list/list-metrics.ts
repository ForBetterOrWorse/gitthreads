import type { Thread } from '../../ipc/bindings/Thread';

/** Pixel height of one row. Matches the `block-size` in `list-row.module.css` (64px token). */
export const ROW_HEIGHT = 64;

/** A row with a third line. Matches the `data-tall` `block-size` in `list-row.module.css` (64px and 24px tokens). */
export const TALL_ROW_HEIGHT = 88;

/** Pixel height of a thread row. The author line is a third line only below the repository line. A Reminders row always has a third line, which ends with the reminder's text. */
export function rowHeight(thread: Thread, showRepoName: boolean, inReminders: boolean): number {
  return inReminders || (showRepoName && thread.authorLogin !== null) ? TALL_ROW_HEIGHT : ROW_HEIGHT;
}

const UNITS: { unit: Intl.RelativeTimeFormatUnit; seconds: number }[] = [
  { unit: 'year', seconds: 31_536_000 },
  { unit: 'month', seconds: 2_592_000 },
  { unit: 'day', seconds: 86_400 },
  { unit: 'hour', seconds: 3_600 },
  { unit: 'minute', seconds: 60 },
];

/** Plain-text relative time for the row's accessible name. */
export function formatRelative(iso: string): string {
  const elapsed = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  const formatter = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  for (const { unit, seconds } of UNITS) {
    if (Math.abs(elapsed) >= seconds) {
      return formatter.format(-Math.trunc(elapsed / seconds), unit);
    }
  }
  return 'just now';
}
