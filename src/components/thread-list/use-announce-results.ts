import { useEffect, useRef } from 'react';
import type { ListNoun } from '../../inbox/select-items';
import { announce } from '../live-region/announce';

/** Long enough that typing a word announces once, after the last keystroke. */
export const ANNOUNCE_DELAY_MS = 500;

/** What a list holds. */
type ResultNoun = ListNoun | 'post' | 'shortcut';

function countLabel(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

export function resultsMessage(count: number, noun: ResultNoun, query: string, scope: 'view' | 'all'): string {
  const trimmed = query.trim();
  const total = count === 0 ? `No ${noun}s` : countLabel(count, noun);
  if (trimmed === '') {
    return total;
  }
  const where = scope === 'all' ? ' in all repositories' : '';
  return `${total} ${count === 1 ? 'matches' : 'match'} "${trimmed}"${where}`;
}

type Filters = {
  /** Identifies which list is shown. Changing it is opening another list, which announces nothing. */
  nav: unknown;
  query: string;
  scope: 'view' | 'all';
  /** The filter choices. Changing them announces the new count. */
  filters: unknown;
};

/**
 * Announces how many entries the list shows after the user changes the search or a filter, for the inbox, the news screen, the Keyboard shortcuts page of Settings, and the Keyboard shortcuts dialog.
 * A sync or a triage action that changes the count says nothing, and neither does opening another list.
 * Pass `null` for `count` while the list is still loading.
 */
export function useAnnounceResults(count: number | null, noun: ResultNoun, { nav, query, scope, filters }: Filters): void {
  const latest = useRef({ count, noun, query, scope });
  latest.current = { count, noun, query, scope };
  const trimmed = query.trim();
  // The scope changes the results only while there is a query.
  const filterKey = JSON.stringify([trimmed, trimmed === '' ? null : scope, filters]);
  const navKey = JSON.stringify(nav);
  const previous = useRef({ navKey, filterKey });

  useEffect(() => {
    const before = previous.current;
    previous.current = { navKey, filterKey };
    if (before.navKey !== navKey || before.filterKey === filterKey) {
      return;
    }
    const timer = window.setTimeout(() => {
      const now = latest.current;
      if (now.count !== null) {
        announce(resultsMessage(now.count, now.noun, now.query, now.scope));
      }
    }, ANNOUNCE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [navKey, filterKey]);
}
