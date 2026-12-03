import { useEffect, useState } from 'react';
import type { ListItem } from '../../inbox/select-items';

/** Outlasts the longest row animation (200ms), so the CSS finishes before the rows settle. */
const SETTLE_MS = 300;

export type ExitingRow = { item: ListItem; offset: number };

type Motion = {
  criteria: string;
  rows: ListItem[];
  /** Each row's top in pixels, for the layout of `rows`. */
  offsets: Map<string, number>;
  exiting: ExitingRow[];
  entering: Set<string>;
  /** The list changed under the same view and has not settled. */
  active: boolean;
};

function offsetOf(offsets: Map<string, number>, key: string): number {
  const offset = offsets.get(key);
  if (offset === undefined) {
    throw new Error(`No offset for row ${key}`);
  }
  return offset;
}

/**
 * Tracks rows that joined or left the list while the view (`criteria`) stayed the same, so they can
 * fade in or out and their neighbors can slide. A different view, the first rows, and rows that
 * only scroll into the window produce no motion.
 */
export function useRowMotion(rows: ListItem[], offsets: Map<string, number>, criteria: string) {
  const [motion, setMotion] = useState<Motion>({ criteria, rows, offsets, exiting: [], entering: new Set(), active: false });

  if (motion.rows === rows && motion.offsets !== offsets) {
    // Section headers moved, for example at midnight, while the rows stayed.
    setMotion({ ...motion, offsets });
  } else if (motion.rows !== rows) {
    if (motion.criteria !== criteria || motion.rows.length === 0) {
      setMotion({ criteria, rows, offsets, exiting: [], entering: new Set(), active: false });
    } else {
      const previousIds = motion.rows.map((row) => row.key);
      const ids = rows.map((row) => row.key);
      const idSet = new Set(ids);
      const previousSet = new Set(previousIds);
      const removed = motion.rows.flatMap((item) => (idSet.has(item.key) ? [] : [{ item, offset: offsetOf(motion.offsets, item.key) }]));
      const added = ids.filter((id) => !previousSet.has(id));
      const reordered = removed.length === 0 && added.length === 0 && ids.some((id, index) => id !== previousIds[index]);
      const exiting = [...motion.exiting.filter((row) => !idSet.has(row.item.key)), ...removed];
      const entering = new Set([...motion.entering, ...added].filter((id) => idSet.has(id)));
      setMotion({ criteria, rows, offsets, exiting, entering, active: motion.active || removed.length > 0 || added.length > 0 || reordered });
    }
  }

  useEffect(() => {
    if (!motion.active) {
      return;
    }
    const timer = setTimeout(() => setMotion((current) => ({ ...current, exiting: [], entering: new Set(), active: false })), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [motion]);

  return { exiting: motion.exiting, entering: motion.entering, sliding: motion.active };
}
