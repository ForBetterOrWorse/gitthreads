import type { ConversationCommit } from '../../ipc/bindings/ConversationCommit';
import type { ConversationEvent } from '../../ipc/bindings/ConversationEvent';
import type { Segment } from './collapse-to-events';

export type CommitSegment = { kind: 'shown'; item: ConversationCommit; children: Segment[] };

export type LabelSegment = { kind: 'shown'; item: ConversationEvent & { event: 'labeled' | 'unlabeled' }; children: Segment[] };

export type ForcePushSegment = { kind: 'shown'; item: ConversationEvent & { event: 'headRefForcePushed' }; children: Segment[] };

/** What the timeline draws next: one segment, a run of consecutive commits that share a heading, or two or more label changes or force pushes that share one line. */
export type TimelineUnit = { kind: 'segment'; segment: Segment } | { kind: 'commits'; author: string | null; commits: CommitSegment[] } | { kind: 'labels'; changes: LabelSegment[] } | { kind: 'forcePushes'; pushes: ForcePushSegment[] };

/** A label change joins a line when it comes this soon after the line's first change. */
const LABEL_WINDOW_MS = 60_000;

function isLabelSegment(segment: Segment): segment is LabelSegment {
  return segment.kind === 'shown' && segment.item.type === 'event' && (segment.item.event === 'labeled' || segment.item.event === 'unlabeled');
}

function isForcePushSegment(segment: Segment): segment is ForcePushSegment {
  return segment.kind === 'shown' && segment.item.type === 'event' && segment.item.event === 'headRefForcePushed';
}

function isCommitSegment(segment: Segment): segment is CommitSegment {
  return segment.kind === 'shown' && segment.item.type === 'commit';
}

function authorOf(commit: ConversationCommit): string | null {
  return commit.author?.login ?? commit.authorName;
}

/**
 * Groups consecutive shown commits into runs, and consecutive label changes or head branch force pushes by one actor into one line.
 * A run ends at any other segment, at the first new item, and where the author or actor changes.
 * A line also ends at the first item of an expanded run (a line has one id, and focus after Load more looks it up by that id).
 * A label line ends too when a change comes over a minute after its first.
 * Segments are in timeline order and `firstNewId` is the first item that is new since the user last read.
 */
export function groupTimeline(segments: Segment[], firstNewId: string | null, expandedRunIds: Set<string> = new Set()): TimelineUnit[] {
  const units: TimelineUnit[] = [];
  let labels: LabelSegment[] = [];

  let pushes: ForcePushSegment[] = [];

  function flushLabels() {
    if (labels.length === 1) {
      units.push({ kind: 'segment', segment: labels[0] });
    } else if (labels.length > 1) {
      units.push({ kind: 'labels', changes: labels });
    }
    labels = [];
  }

  function flushPushes() {
    if (pushes.length === 1) {
      units.push({ kind: 'segment', segment: pushes[0] });
    } else if (pushes.length > 1) {
      units.push({ kind: 'forcePushes', pushes });
    }
    pushes = [];
  }

  function continues(first: LabelSegment | ForcePushSegment, next: LabelSegment | ForcePushSegment) {
    return first.item.actor === next.item.actor && next.item.id !== firstNewId && !expandedRunIds.has(next.item.id);
  }

  for (const segment of segments) {
    if (isLabelSegment(segment)) {
      flushPushes();
      const [first] = labels;
      const joins = first !== undefined && continues(first, segment) && Date.parse(segment.item.createdAt) - Date.parse(first.item.createdAt) <= LABEL_WINDOW_MS;
      if (!joins) {
        flushLabels();
      }
      labels.push(segment);
      continue;
    }
    flushLabels();
    if (isForcePushSegment(segment)) {
      const [first] = pushes;
      if (first !== undefined && !continues(first, segment)) {
        flushPushes();
      }
      pushes.push(segment);
      continue;
    }
    flushPushes();
    if (!isCommitSegment(segment)) {
      units.push({ kind: 'segment', segment });
      continue;
    }
    const author = authorOf(segment.item);
    const last = units[units.length - 1] as TimelineUnit | undefined;
    if (last?.kind === 'commits' && last.author === author && segment.item.id !== firstNewId) {
      last.commits.push(segment);
    } else {
      units.push({ kind: 'commits', author, commits: [segment] });
    }
  }
  flushLabels();
  flushPushes();
  return units;
}
