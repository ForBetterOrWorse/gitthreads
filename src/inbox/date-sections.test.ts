import { describe, expect, it } from 'vitest';
import type { Thread } from '../ipc/bindings/Thread';
import type { ThreadAttention } from '../ipc/bindings/ThreadAttention';
import { sectionStarts, type DateSection } from './date-sections';
import type { ListItem } from './select-items';

// Local times, so the cases hold in every time zone. "Now" is the morning of Friday, December 4, 2026.
const today = new Date(2026, 11, 4);

function threadItem(activityAt: Date): ListItem {
  return { key: activityAt.toISOString(), thread: { activityAt: activityAt.toISOString() } as Thread, attention: null };
}

describe('sectionStarts', () => {
  it.each<[string, Date, DateSection]>([
    ['local midnight today', new Date(2026, 11, 4, 0, 0), 'today'],
    ['a time later than now', new Date(2026, 11, 5, 9, 0), 'today'],
    ['one minute before midnight', new Date(2026, 11, 3, 23, 59), 'yesterday'],
    ['the start of yesterday', new Date(2026, 11, 3, 0, 0), 'yesterday'],
    ['two days ago', new Date(2026, 11, 2, 12, 0), 'previous-7-days'],
    ['the start of the seventh day back', new Date(2026, 10, 27, 0, 0), 'previous-7-days'],
    ['just before the seventh day back', new Date(2026, 10, 26, 23, 59), 'previous-30-days'],
    ['the start of the thirtieth day back', new Date(2026, 10, 4, 0, 0), 'previous-30-days'],
    ['just before the thirtieth day back', new Date(2026, 10, 3, 23, 59), 'older'],
  ])('should put %s in its section', (_label, time, expected) => {
    expect(sectionStarts([threadItem(time)], today)).toEqual([expected]);
  });

  it('should mark only the first item of each section in a newest-first list', () => {
    const items = [new Date(2026, 11, 4, 9), new Date(2026, 11, 4, 8), new Date(2026, 11, 3, 20), new Date(2026, 9, 1), new Date(2026, 8, 1)].map(threadItem);

    expect(sectionStarts(items, today)).toEqual(['today', null, 'yesterday', 'older', null]);
  });

  it('should place an attention item by its latest event, the time its row shows', () => {
    const attention = { latestEventAt: new Date(2026, 11, 4, 8).toISOString() } as ThreadAttention;
    const item: ListItem = { key: 'a', thread: { activityAt: new Date(2026, 9, 1).toISOString() } as Thread, attention };

    expect(sectionStarts([item], today)).toEqual(['today']);
  });
});
