import { useEffect, useState } from 'react';

/** Follows `active` after it has stayed true for `delayMs`. It turns false at once, so a short-lived state never shows. */
export function useDelayedShow(active: boolean, delayMs: number): boolean {
  const [elapsed, setElapsed] = useState(false);

  if (!active && elapsed) {
    setElapsed(false);
  }

  useEffect(() => {
    if (!active) {
      return;
    }
    const timer = setTimeout(() => setElapsed(true), delayMs);
    return () => clearTimeout(timer);
  }, [active, delayMs]);

  return active && elapsed;
}
