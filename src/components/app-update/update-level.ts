/** How strongly the app nudges the user to install a ready version, by how long it has waited. */
export type UpdateLevel = 'ready' | 'soon' | 'urgent';

const DAY_MS = 24 * 60 * 60 * 1000;
const SOON_AFTER_MS = 7 * DAY_MS;
const URGENT_AFTER_MS = 14 * DAY_MS;

/** `waitingSince` is when the first newer version became ready. A time in the future (the clock was set back) counts as no wait. */
export function updateLevel(waitingSince: string, now: Date): UpdateLevel {
  const waited = waitedMs(waitingSince, now);
  if (waited >= URGENT_AFTER_MS) {
    return 'urgent';
  }
  if (waited >= SOON_AFTER_MS) {
    return 'soon';
  }
  return 'ready';
}

/** The delay until the level next changes, or `null` once it is `urgent`. */
export function msUntilNextLevel(waitingSince: string, now: Date): number | null {
  const waited = waitedMs(waitingSince, now);
  if (waited >= URGENT_AFTER_MS) {
    return null;
  }
  return (waited >= SOON_AFTER_MS ? URGENT_AFTER_MS : SOON_AFTER_MS) - waited;
}

function waitedMs(waitingSince: string, now: Date): number {
  return Math.max(0, now.getTime() - Date.parse(waitingSince));
}
