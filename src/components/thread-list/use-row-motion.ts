import { useEffect, useState } from 'react';

/** Outlasts the longest row animation (200ms), so the CSS finishes before the rows settle. */
const SETTLE_MS = 300;

/** A row that just left the list, at the offset it left from. */
export type ExitingRow<Item> = { key: string; item: Item; offset: number };

type Motion<Item> = {
  criteria: string;
  rows: Item[];
  /** The key of each row in `rows`. */
  ids: string[];
  /** Each row's top in pixels, for the layout of `rows`. */
  offsets: Map<string, number>;
  exiting: ExitingRow<Item>[];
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
 * only scroll into the window produce no motion. `ids` holds the key of each row in `rows`.
 */
export function useRowMotion<Item>(rows: Item[], ids: string[], offsets: Map<string, number>, criteria: string) {
  const [motion, setMotion] = useState<Motion<Item>>({ criteria, rows, ids, offsets, exiting: [], entering: new Set(), active: false });

  if (motion.rows === rows && motion.offsets !== offsets) {
    // Section headers moved, for example at midnight, while the rows stayed.
    setMotion({ ...motion, offsets });
  } else if (motion.rows !== rows) {
    if (motion.criteria !== criteria || motion.rows.length === 0) {
      setMotion({ criteria, rows, ids, offsets, exiting: [], entering: new Set(), active: false });
    } else {
      const previousIds = motion.ids;
      const idSet = new Set(ids);
      const previousSet = new Set(previousIds);
      const removed = motion.rows.flatMap((item, index) => (idSet.has(previousIds[index]) ? [] : [{ key: previousIds[index], item, offset: offsetOf(motion.offsets, previousIds[index]) }]));
      const added = ids.filter((id) => !previousSet.has(id));
      const reordered = removed.length === 0 && added.length === 0 && ids.some((id, index) => id !== previousIds[index]);
      const exiting = [...motion.exiting.filter((row) => !idSet.has(row.key)), ...removed];
      const entering = new Set([...motion.entering, ...added].filter((id) => idSet.has(id)));
      setMotion({ criteria, rows, ids, offsets, exiting, entering, active: motion.active || removed.length > 0 || added.length > 0 || reordered });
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
