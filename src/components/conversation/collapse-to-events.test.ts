import { describe, expect, it } from 'vitest';
import type { ConversationEntry } from '../../ipc/bindings/ConversationEntry';
import { collapseToEvents, condenseLongThread, expandRuns, type Segment } from './collapse-to-events';

function entry(id: string, createdAt: string, children: ConversationEntry[] = []): ConversationEntry {
  return { type: 'comment', id, author: null, createdAt, bodyHtml: '', reviewState: null, onBehalfOf: [], path: null, diffHunk: null, previousReviewState: null, minimized: null, edited: null, truncated: false, children };
}

const ref = (id: string, createdAt: string) => ({ id, createdAt });

/** The segment tree as ids: a shown item is its id (with children in an array), a hidden run is `hidden:<ids>`, a missing event `unavailable:<id>`. */
function shape(segments: Segment[]): unknown[] {
  return segments.map((segment) => {
    switch (segment.kind) {
      case 'shown':
        return segment.children.length === 0 ? segment.item.id : [segment.item.id, shape(segment.children)];
      case 'hidden':
        return `hidden:${segment.items.map((item) => item.id).join(',')}`;
      case 'unavailable':
        return `unavailable:${segment.event.id}`;
    }
  });
}

const items = [entry('post', '2026-06-01T01:00:00Z'), entry('a', '2026-06-01T02:00:00Z'), entry('b', '2026-06-01T03:00:00Z'), entry('c', '2026-06-01T04:00:00Z'), entry('d', '2026-06-01T05:00:00Z')];

describe('collapseToEvents', () => {
  it('should show only the events and collapse each run between them', () => {
    const segments = collapseToEvents(items, [ref('a', '2026-06-01T02:00:00Z'), ref('d', '2026-06-01T05:00:00Z')]);

    expect(shape(segments)).toEqual(['hidden:post', 'a', 'hidden:b,c', 'd']);
  });

  it('should show a parent for a matching child and collapse its other children', () => {
    const review = entry('r', '2026-06-01T02:00:00Z', [entry('r1', '2026-06-01T02:00:00Z'), entry('r2', '2026-06-01T02:00:00Z'), entry('r3', '2026-06-01T02:00:00Z')]);

    const segments = collapseToEvents([items[0], review], [ref('r2', '2026-06-01T02:00:00Z')]);

    expect(shape(segments)).toEqual(['hidden:post', ['r', ['hidden:r1', 'r2', 'hidden:r3']]]);
  });

  it('should place an event missing from the conversation at its time, splitting the hidden run', () => {
    const segments = collapseToEvents(items, [ref('gone', '2026-06-01T03:30:00Z'), ref('d', '2026-06-01T05:00:00Z')]);

    expect(shape(segments)).toEqual(['hidden:post,a,b', 'unavailable:gone', 'hidden:c', 'd']);
  });

  it('should put a missing event newer than every item last', () => {
    const segments = collapseToEvents(items.slice(0, 2), [ref('gone', '2026-06-02T00:00:00Z')]);

    expect(shape(segments)).toEqual(['hidden:post,a', 'unavailable:gone']);
  });
});

describe('expandRuns', () => {
  it('should expand only the run named by its first item and keep the others hidden', () => {
    const segments = collapseToEvents(items, [ref('a', '2026-06-01T02:00:00Z'), ref('d', '2026-06-01T05:00:00Z')]);

    expect(shape(expandRuns(segments, new Set(['b'])))).toEqual(['hidden:post', 'a', 'b', 'c', 'd']);
  });

  it('should expand a run inside a shown parent', () => {
    const review = entry('r', '2026-06-01T02:00:00Z', [entry('r1', '2026-06-01T02:00:00Z'), entry('r2', '2026-06-01T02:00:00Z')]);
    const segments = collapseToEvents([review], [ref('r2', '2026-06-01T02:00:00Z')]);

    expect(shape(expandRuns(segments, new Set(['r1'])))).toEqual([['r', ['r1', 'r2']]]);
  });
});

describe('condenseLongThread', () => {
  /** A thread of `count` top-level comments `i0`, `i1`, …, one minute apart. `i20` holds a reply, `i20-reply`. */
  function thread(count: number): ConversationEntry[] {
    return Array.from({ length: count }, (_, index) => {
      const createdAt = new Date(Date.UTC(2026, 5, 1, 0, index)).toISOString();
      return entry(`i${index}`, createdAt, index === 20 ? [entry('i20-reply', createdAt)] : []);
    });
  }

  /** Shown ids `i<from>` to `i<to - 1>`, as `shape` lists them. */
  const shown = (from: number, to: number) => Array.from({ length: to - from }, (_, offset) => (from + offset === 20 ? ['i20', ['i20-reply']] : `i${from + offset}`));
  const hidden = (from: number, to: number) => `hidden:${Array.from({ length: to - from }, (_, offset) => `i${from + offset}`).join(',')}`;

  it.each([
    { case: 'a thread of 30 items shows whole', count: 30, firstNewId: null, expected: shown(0, 30) },
    { case: 'a thread of 31 items hides the one item between the first 15 and the last 15', count: 31, firstNewId: null, expected: [...shown(0, 15), hidden(15, 16), ...shown(16, 31)] },
    { case: 'a read thread of 50 items hides all but the first 15 and the last 15', count: 50, firstNewId: null, expected: [...shown(0, 15), hidden(15, 35), ...shown(35, 50)] },
    { case: 'a first new item in the middle ends the hidden run before it', count: 50, firstNewId: 'i25', expected: [...shown(0, 15), hidden(15, 25), ...shown(25, 50)] },
    { case: 'a first new reply ends the hidden run before the item that holds it', count: 50, firstNewId: 'i20-reply', expected: [...shown(0, 15), hidden(15, 20), ...shown(20, 50)] },
    { case: 'a first new item in the last 15 leaves the run as in a read thread', count: 50, firstNewId: 'i40', expected: [...shown(0, 15), hidden(15, 35), ...shown(35, 50)] },
    { case: 'a first new item right after the first 15 hides nothing', count: 50, firstNewId: 'i15', expected: shown(0, 50) },
  ])('should condense when $case', ({ count, firstNewId, expected }) => {
    expect(shape(condenseLongThread(thread(count), firstNewId))).toEqual(expected);
  });

  it('should keep every item shown when a thread grows past what was on screen', () => {
    expect(shape(condenseLongThread(thread(32), null, 'i15'))).toEqual(shown(0, 32));
  });
});
