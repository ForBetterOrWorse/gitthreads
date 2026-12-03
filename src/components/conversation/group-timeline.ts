import type { ConversationCommit } from '../../ipc/bindings/ConversationCommit';
import type { Segment } from './collapse-to-events';

export type CommitSegment = { kind: 'shown'; item: ConversationCommit; children: Segment[] };

/** What the timeline draws next: one segment, or a run of consecutive commits that share a heading. */
export type TimelineUnit = { kind: 'segment'; segment: Segment } | { kind: 'commits'; author: string | null; commits: CommitSegment[] };

function isCommitSegment(segment: Segment): segment is CommitSegment {
  return segment.kind === 'shown' && segment.item.type === 'commit';
}

function authorOf(commit: ConversationCommit): string | null {
  return commit.author?.login ?? commit.authorName;
}

/**
 * Groups consecutive shown commits into runs. A run ends at any other segment, at the first new item, and where the author changes.
 * Segments are in timeline order and `firstNewId` is the first item created after the user last read.
 */
export function groupTimeline(segments: Segment[], firstNewId: string | null): TimelineUnit[] {
  const units: TimelineUnit[] = [];
  for (const segment of segments) {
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
  return units;
}
