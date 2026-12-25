import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListNoun } from '../../inbox/select-items';
import { NO_FILTERS, type ListFilters, type NavKey } from '../../store/view-store';
import { setAnnouncer } from '../live-region/announce';
import { ANNOUNCE_DELAY_MS, resultsMessage, useAnnounceResults } from './use-announce-results';

describe('resultsMessage', () => {
  it.each([
    [24, 'thread', '', 'view', '24 threads'],
    [1, 'item', '', 'view', '1 item'],
    [0, 'thread', '', 'view', 'No threads'],
    [3, 'thread', ' fix ', 'view', '3 threads match "fix"'],
    [1, 'thread', 'fix', 'view', '1 thread matches "fix"'],
    [0, 'item', 'fix', 'view', 'No items match "fix"'],
    [2, 'thread', 'fix', 'all', '2 threads match "fix" in all repositories'],
  ] as const)('should describe %i %s for query "%s" in scope %s as "%s"', (count, noun, query, scope, expected) => {
    expect(resultsMessage(count, noun, query, scope)).toBe(expected);
  });
});

type Props = {
  count: number | null;
  noun: ListNoun;
  nav: NavKey;
  query: string;
  scope: 'view' | 'all';
  filters: ListFilters;
};

const initial: Props = { count: 5, noun: 'thread', nav: { kind: 'bookmarked' }, query: '', scope: 'view', filters: NO_FILTERS };

describe('useAnnounceResults', () => {
  let messages: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    messages = [];
    setAnnouncer((message) => messages.push(message));
  });

  afterEach(() => {
    setAnnouncer(null);
    vi.useRealTimers();
  });

  function setup() {
    return renderHook(({ count, noun, ...filters }: Props) => useAnnounceResults(count, noun, filters), { initialProps: initial });
  }

  it('should announce nothing when the list first shows', () => {
    setup();
    act(() => vi.advanceTimersByTime(ANNOUNCE_DELAY_MS));

    expect(messages).toEqual([]);
  });

  it('should announce once, after typing stops, with the count at that moment', () => {
    const { rerender } = setup();

    rerender({ ...initial, query: 'f', count: 4 });
    act(() => vi.advanceTimersByTime(ANNOUNCE_DELAY_MS - 1));
    rerender({ ...initial, query: 'fi', count: 3 });
    rerender({ ...initial, query: 'fix', count: 2 });
    act(() => vi.advanceTimersByTime(ANNOUNCE_DELAY_MS));

    expect(messages).toEqual(['2 threads match "fix"']);
  });

  it.each([
    ['the read state filter', { filters: { ...NO_FILTERS, readStates: ['unread'] } }],
    ['the type and status filters', { filters: { types: ['pull-request'], statuses: ['merged'], checks: [], authors: [], readStates: [], teams: [], reminders: [] } }],
  ] as const)('should announce the count when %s changes', (_, change) => {
    const { rerender } = setup();

    rerender({ ...initial, ...change, count: 2 });
    act(() => vi.advanceTimersByTime(ANNOUNCE_DELAY_MS));

    expect(messages).toEqual(['2 threads']);
  });

  it('should announce the new results when the scope changes during a search', () => {
    const { rerender } = setup();
    rerender({ ...initial, query: 'fix', count: 1 });
    act(() => vi.advanceTimersByTime(ANNOUNCE_DELAY_MS));

    rerender({ ...initial, query: 'fix', scope: 'all', count: 4 });
    act(() => vi.advanceTimersByTime(ANNOUNCE_DELAY_MS));

    expect(messages).toEqual(['1 thread matches "fix"', '4 threads match "fix" in all repositories']);
  });

  it.each([
    ['a sync or triage action changes the count', { count: 4 }],
    ['the scope changes with no search', { scope: 'all' }],
    ['another list opens', { nav: { kind: 'inbox' }, filters: { ...NO_FILTERS, readStates: ['unread'] }, count: 9 }],
    ['the list is still loading', { count: null, query: 'fix' }],
  ] as const)('should announce nothing when %s', (_, change) => {
    const { rerender } = setup();

    rerender({ ...initial, ...change });
    act(() => vi.advanceTimersByTime(ANNOUNCE_DELAY_MS));

    expect(messages).toEqual([]);
  });
});
