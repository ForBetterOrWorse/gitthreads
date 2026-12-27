import type { AttentionEventRef } from '../../ipc/bindings/AttentionEventRef';
import type { ConversationEntry } from '../../ipc/bindings/ConversationEntry';
import type { ConversationItem } from '../../ipc/bindings/ConversationItem';

/**
 * One piece of a timeline: an item that shows (with its children as segments of their own), a run of items
 * collapsed into "N hidden items", or an attention event missing from the conversation.
 */
export type Segment = { kind: 'shown'; item: ConversationItem; children: Segment[] } | { kind: 'hidden'; items: ConversationItem[] } | { kind: 'unavailable'; event: AttentionEventRef };

export function isEntry(item: ConversationItem): item is ConversationEntry {
  return item.type === 'post' || item.type === 'comment' || item.type === 'review';
}

/** Every item shows, nested children included. */
export function showAll(items: ConversationItem[]): Segment[] {
  return items.map((item) => ({ kind: 'shown', item, children: isEntry(item) ? showAll(item.children) : [] }));
}

function contains(item: ConversationItem, ids: Set<string>): boolean {
  return ids.has(item.id) || (isEntry(item) && item.children.some((child) => contains(child, ids)));
}

function collectIds(items: ConversationItem[], into: Set<string>): Set<string> {
  for (const item of items) {
    into.add(item.id);
    if (isEntry(item)) {
      collectIds(item.children, into);
    }
  }
  return into;
}

/** An item shows when it or a child is one of the events; its other children collapse the same way. Neighboring non-matching items join one hidden run. */
function append(segments: Segment[], item: ConversationItem, ids: Set<string>) {
  if (contains(item, ids)) {
    const children: Segment[] = [];
    if (isEntry(item)) {
      for (const child of item.children) {
        append(children, child, ids);
      }
    }
    segments.push({ kind: 'shown', item, children });
    return;
  }
  const last = segments[segments.length - 1] as Segment | undefined;
  if (last?.kind === 'hidden') {
    last.items.push(item);
  } else {
    segments.push({ kind: 'hidden', items: [item] });
  }
}

/**
 * The timeline of one attention item: its events show in timeline order and everything between them collapses.
 * An event the conversation no longer holds becomes an `unavailable` segment at its `createdAt` position among the top-level items.
 * `events` run oldest first.
 */
export function collapseToEvents(items: ConversationItem[], events: AttentionEventRef[]): Segment[] {
  const present = collectIds(items, new Set());
  const ids = new Set(events.map((event) => event.id));
  const missing = events.filter((event) => !present.has(event.id));
  const segments: Segment[] = [];
  let next = 0;
  for (const item of items) {
    const time = Date.parse(item.createdAt);
    while (next < missing.length && Date.parse(missing[next].createdAt) < time) {
      segments.push({ kind: 'unavailable', event: missing[next] });
      next += 1;
    }
    append(segments, item, ids);
  }
  for (const event of missing.slice(next)) {
    segments.push({ kind: 'unavailable', event });
  }
  return segments;
}

/** How many top-level items GitHub's issue page shows at each end of a long timeline before hiding the rest behind Load more. */
export const SHOWN_AT_EACH_END = 15;

/**
 * The index of the top-level item where a long thread's hidden run ends. The run stops before the last `SHOWN_AT_EACH_END`
 * items, before the item holding `firstNewId`, and before the item `shownId`. A null or unknown id sets no limit.
 */
export function foldEnd(items: ConversationItem[], firstNewId: string | null, shownId: string | null): number {
  const limit = (index: number) => (index === -1 ? items.length : index);
  const newIndex = items.findIndex((item) => firstNewId !== null && contains(item, new Set([firstNewId])));
  const shownIndex = items.findIndex((item) => item.id === shownId);
  return Math.min(items.length - SHOWN_AT_EACH_END, limit(newIndex), limit(shownIndex));
}

/**
 * A whole thread, condensed as GitHub's issue page condenses a long one: the first and last `SHOWN_AT_EACH_END` top-level items show
 * and the items between them collapse into one hidden run. Nothing from the first new item on hides, because the reader opened the
 * thread to read it, so the run ends before that item's top-level item. `firstNewId` is the first item that is new since the user last read.
 * `shownId` is the first item already on screen after the run: nothing from it on hides, so what the reader sees stays.
 */
export function condenseLongThread(items: ConversationItem[], firstNewId: string | null, shownId: string | null = null): Segment[] {
  const end = foldEnd(items, firstNewId, shownId);
  if (end <= SHOWN_AT_EACH_END) {
    return showAll(items);
  }
  return [...showAll(items.slice(0, SHOWN_AT_EACH_END)), { kind: 'hidden', items: items.slice(SHOWN_AT_EACH_END, end) }, ...showAll(items.slice(end))];
}

/** The first item id of every hidden run, nested ones included. A run is named by its first item id, as `expandRuns` takes it. */
export function hiddenRunIds(segments: Segment[]): string[] {
  return segments.flatMap((segment) => {
    if (segment.kind === 'hidden') {
      return [segment.items[0].id];
    }
    return segment.kind === 'shown' ? hiddenRunIds(segment.children) : [];
  });
}

/** Replaces each hidden run whose first item id is in `expanded` with its items, fully shown. */
export function expandRuns(segments: Segment[], expanded: Set<string>): Segment[] {
  return segments.flatMap((segment): Segment[] => {
    if (segment.kind === 'hidden') {
      return expanded.has(segment.items[0].id) ? showAll(segment.items) : [segment];
    }
    if (segment.kind === 'shown') {
      return [{ ...segment, children: expandRuns(segment.children, expanded) }];
    }
    return [segment];
  });
}
