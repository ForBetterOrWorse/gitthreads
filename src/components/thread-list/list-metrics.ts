/** Pixel height of one row. Matches the `block-size` in `thread-row.module.css` (48px + 8px tokens). */
export const ROW_HEIGHT = 56;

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
