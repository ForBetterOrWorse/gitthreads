import { useEffect, useRef } from 'react';
import type { ListNoun } from '../../inbox/select-items';
import type { NavKey, StateFilter } from '../../store/view-store';
import { announce } from '../live-region/announce';

/** Long enough that typing a word announces once, after the last keystroke. */
export const ANNOUNCE_DELAY_MS = 500;

export function countLabel(count: number, noun: ListNoun): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

export function resultsMessage(count: number, noun: ListNoun, query: string, scope: 'view' | 'all'): string {
  const trimmed = query.trim();
  const total = count === 0 ? `No ${noun}s` : countLabel(count, noun);
  if (trimmed === '') {
    return total;
  }
  const where = scope === 'all' ? ' in all repositories' : '';
  return `${total} ${count === 1 ? 'matches' : 'match'} "${trimmed}"${where}`;
}

type Filters = {
  nav: NavKey;
  query: string;
  scope: 'view' | 'all';
  unreadOnly: boolean;
  stateFilter: StateFilter;
};

/**
 * Announces how many entries the list shows after the user changes the search or a filter.
 * A sync or a triage action that changes the count says nothing, and neither does opening another list.
 * Pass `null` for `count` while the list is still loading.
 */
export function useAnnounceResults(count: number | null, noun: ListNoun, { nav, query, scope, unreadOnly, stateFilter }: Filters): void {
  const latest = useRef({ count, noun, query, scope });
  latest.current = { count, noun, query, scope };
  const trimmed = query.trim();
  // The scope changes the results only while there is a query.
  const filterKey = JSON.stringify([trimmed, trimmed === '' ? null : scope, unreadOnly, stateFilter]);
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
