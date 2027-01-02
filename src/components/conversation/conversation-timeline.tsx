import { CircleSlashIcon, TagIcon } from '@primer/octicons-react';
import { Avatar, Timeline } from '@primer/react';
import { Fragment, memo, useEffect, useMemo, useRef, useState } from 'react';
import { useSessionStore } from '../../store/session-store';
import type { AttentionEventRef } from '../../ipc/bindings/AttentionEventRef';
import type { Conversation } from '../../ipc/bindings/Conversation';
import type { ConversationKind } from '../../ipc/bindings/ConversationKind';
import type { NewSince } from '../../ipc/bindings/NewSince';
import { LinkDelegation } from '../link-delegation';
import { collapseToEvents, condenseLongThread, expandRuns, foldEnd, isEntry, SHOWN_AT_EACH_END } from './collapse-to-events';
import { EditHistoryContext } from './edit-history';
import { groupTimeline, type TimelineUnit } from './group-timeline';
import { initialExpandedRuns, rememberExpandedRuns } from './expanded-runs';
import { sizedAvatarUrl } from '../sized-avatar-url';
import { CommitsHeading, CommitRow, type HeadCommit } from './commit-rows';
import { firstNewItemId } from './first-new-item';
import { reviewActivity, CommentBox, ReviewActivity, ThreadAuthorContext } from './timeline-comments';
import { EventBadge, EventLine, ForcePushesLine, LabelsLine } from './timeline-events';
import { focusProps, GHOST, HiddenRun, NewDivider, segmentKey, UNAVAILABLE_TEXT, type Expansion } from './timeline-parts';
import styles from './conversation-timeline.module.css';

function firstItemId(unit: TimelineUnit): string | null {
  switch (unit.kind) {
    case 'commits':
      return unit.commits[0].item.id;
    case 'labels':
      return unit.changes[0].item.id;
    case 'forcePushes':
      return unit.pushes[0].item.id;
    case 'segment':
      return unit.segment.kind === 'shown' ? unit.segment.item.id : null;
  }
}

/** Whether GitHub's line under a pull request's merge or close shows: something follows the event, and it doesn't start with a line of its own. GitHub draws none on an issue. */
function hasBreakAfter(kind: ConversationKind, unit: TimelineUnit, next: TimelineUnit | undefined, firstNewId: string | null): boolean {
  const event = unit.kind === 'segment' && unit.segment.kind === 'shown' && unit.segment.item.type === 'event' ? unit.segment.item.event : null;
  const endsPullRequest = kind === 'pullRequest' && (event === 'merged' || event === 'closed');
  if (!endsPullRequest || next === undefined) {
    return false;
  }
  const isHiddenRun = next.kind === 'segment' && next.segment.kind === 'hidden';
  return !isHiddenRun && (firstNewId === null || firstItemId(next) !== firstNewId);
}

type ConversationTimelineProps = {
  /** The open list item. A page that replaces this one expands the same hidden runs of it. */
  itemKey?: string;
  conversation: Conversation;
  /** What the reader had seen when the thread was opened. A divider sits before the first new item. */
  newSince?: NewSince | null;
  /** GitHub confirmed this copy. A saved copy may be much shorter than the thread, so it doesn't count as what the reader has seen. */
  confirmed?: boolean;
  /** The live result for the head commit, shown in place of its saved one. `null` until the checks answer, and after they fail. */
  headCommit?: HeadCommit | null;
  /**
   * An attention item's events. When set, only they show, and the rest of the conversation collapses into hidden runs.
   * `expanded` names the runs that show by their first item id, and `onExpand` asks to show one.
   */
  collapse?: { events: AttentionEventRef[]; expanded: Set<string>; onExpand: (firstId: string) => void };
  /** Ends the timeline with a dividing line, for content that follows it. The last item's rail then runs down to the line. */
  endBreak?: boolean;
};

export const ConversationTimeline = memo(function ConversationTimeline({ itemKey, conversation, newSince = null, confirmed = true, headCommit = null, collapse, endBreak = false }: ConversationTimelineProps) {
  const [focusId, setFocusId] = useState<string | null>(null);
  // The whole thread's expanded runs. They last as long as this timeline, which the pane mounts once per opened thread.
  const [wholeThreadExpanded, setWholeThreadExpanded] = useState<Set<string>>(() => initialExpandedRuns(itemKey ?? null));
  const rootRef = useRef<HTMLDivElement>(null);
  const events = collapse?.events;
  const expanded = collapse?.expanded ?? wholeThreadExpanded;
  const login = useSessionStore((store) => store.session?.account?.login ?? null);
  const firstNewId = firstNewItemId(conversation.items, newSince, login);
  // The first item shown after a long thread's hidden run. What shows stays shown while the thread is open, so it only moves earlier.
  const [shownId, setShownId] = useState<string | null>(null);
  if (confirmed && collapse === undefined) {
    const end = foldEnd(conversation.items, firstNewId, shownId);
    const nextShownId = conversation.items[Math.max(end, SHOWN_AT_EACH_END)]?.id ?? null;
    if (nextShownId !== shownId) {
      setShownId(nextShownId);
    }
  }
  useEffect(() => {
    if (itemKey !== undefined) {
      rememberExpandedRuns(itemKey, expanded);
    }
  }, [itemKey, expanded]);
  const segments = useMemo(() => expandRuns(events ? collapseToEvents(conversation.items, events) : condenseLongThread(conversation.items, firstNewId, shownId), expanded), [conversation.items, events, firstNewId, shownId, expanded]);

  useEffect(() => {
    if (focusId !== null) {
      rootRef.current?.querySelector<HTMLElement>(`[data-item-id="${CSS.escape(focusId)}"]`)?.focus();
    }
  }, [focusId]);

  const expansion: Expansion = {
    onExpand: (firstId) => {
      if (collapse) {
        collapse.onExpand(firstId);
      } else {
        setWholeThreadExpanded((current) => new Set(current).add(firstId));
      }
      setFocusId(firstId);
    },
    focusId,
  };

  const editHistory = useMemo(() => ({ threadId: conversation.threadId, kind: conversation.kind, htmlUrl: conversation.htmlUrl }), [conversation.threadId, conversation.kind, conversation.htmlUrl]);
  const units = groupTimeline(segments, firstNewId, expanded);
  // The post is the thread's opening text.
  const post = conversation.items.filter(isEntry).find((item) => item.type === 'post');
  const threadAuthor = post?.author ?? null;

  return (
    <EditHistoryContext value={editHistory}>
      <ThreadAuthorContext value={threadAuthor}>
        <LinkDelegation ref={rootRef}>
          <Timeline className={styles.timeline}>
            {(conversation.branch !== null || events !== undefined) && segments.length > 0 && <Timeline.Break className={styles.startBreak} aria-hidden="true" />}
            {units.map((unit, index) => {
              if (unit.kind === 'commits') {
                const [first] = unit.commits;
                return (
                  <Fragment key={`commits:${first.item.id}`}>
                    {index > 0 && first.item.id === firstNewId && <NewDivider />}
                    {unit.commits.length > 1 && <CommitsHeading author={unit.author} avatarUrl={first.item.author?.avatarUrl ?? null} count={unit.commits.length} />}
                    {unit.commits.map(({ item }, position) => (
                      <CommitRow key={item.id} commit={item} headCommit={headCommit} focusId={focusId} condensed={position > 0} />
                    ))}
                  </Fragment>
                );
              }
              if (unit.kind === 'labels') {
                const [{ item: first }] = unit.changes;
                return (
                  <Fragment key={first.id}>
                    {index > 0 && first.id === firstNewId && <NewDivider />}
                    <Timeline.Item {...focusProps(first.id, focusId)} className={styles.eventItem}>
                      <Timeline.Badge>
                        <TagIcon />
                      </Timeline.Badge>
                      <Timeline.Body>
                        <LabelsLine changes={unit.changes} />
                      </Timeline.Body>
                    </Timeline.Item>
                  </Fragment>
                );
              }
              if (unit.kind === 'forcePushes') {
                const [{ item: first }] = unit.pushes;
                return (
                  <Fragment key={first.id}>
                    {index > 0 && first.id === firstNewId && <NewDivider />}
                    <Timeline.Item {...focusProps(first.id, focusId)} className={styles.eventItem}>
                      <EventBadge kind={conversation.kind} event={first} />
                      <Timeline.Body>
                        <ForcePushesLine pushes={unit.pushes} />
                      </Timeline.Body>
                    </Timeline.Item>
                  </Fragment>
                );
              }
              const { segment } = unit;
              if (segment.kind === 'hidden') {
                return <HiddenRun key={segmentKey(segment)} items={segment.items} onExpand={expansion.onExpand} />;
              }
              if (segment.kind === 'unavailable') {
                return (
                  <Timeline.Item key={segmentKey(segment)} className={styles.eventItem}>
                    <Timeline.Badge>
                      <CircleSlashIcon />
                    </Timeline.Badge>
                    <Timeline.Body>
                      <span className={styles.eventText}>{UNAVAILABLE_TEXT}</span>
                    </Timeline.Body>
                  </Timeline.Item>
                );
              }
              const { item } = segment;
              if (item.type === 'commit') {
                throw new Error('A commit always belongs to a commit run');
              }
              const activity = isEntry(item) ? reviewActivity(item) : null;
              return (
                <Fragment key={item.id}>
                  {index > 0 && item.id === firstNewId && <NewDivider />}
                  {isEntry(item) ? (
                    activity !== null ? (
                      <ReviewActivity entry={item} childSegments={segment.children} htmlUrl={conversation.htmlUrl} firstNewId={firstNewId} expansion={expansion} focusId={focusId} activity={activity} />
                    ) : (
                      <Timeline.Item {...focusProps(item.id, focusId)} className={styles.avatarItem}>
                        <Timeline.Badge className={styles.avatarBadge}>
                          <Avatar loading="lazy" src={sizedAvatarUrl((item.author ?? GHOST).avatarUrl)} size={40} alt={(item.author ?? GHOST).login} />
                        </Timeline.Badge>
                        <Timeline.Body className={styles.avatarBody}>
                          <div className={styles.avatarPointer}>
                            <CommentBox entry={item} childSegments={segment.children} htmlUrl={conversation.htmlUrl} firstNewId={firstNewId} expansion={expansion} headerAvatar />
                          </div>
                        </Timeline.Body>
                      </Timeline.Item>
                    )
                  ) : (
                    <Timeline.Item {...focusProps(item.id, focusId)} className={item.event === 'headRefDeleted' ? `${styles.eventItem} ${styles.branchDeletion}` : styles.eventItem}>
                      <EventBadge kind={conversation.kind} event={item} />
                      <Timeline.Body>
                        <EventLine event={item} kind={conversation.kind} htmlUrl={conversation.htmlUrl} />
                      </Timeline.Body>
                    </Timeline.Item>
                  )}
                  {hasBreakAfter(conversation.kind, unit, units[index + 1] as TimelineUnit | undefined, firstNewId) && <Timeline.Break className={styles.timelineBreak} aria-hidden="true" />}
                </Fragment>
              );
            })}
            {endBreak && segments.length > 0 && <Timeline.Break className={styles.endBreak} aria-hidden="true" />}
          </Timeline>
        </LinkDelegation>
      </ThreadAuthorContext>
    </EditHistoryContext>
  );
});
