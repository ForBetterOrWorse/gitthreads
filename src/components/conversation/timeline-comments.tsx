import { CheckCircleFillIcon, CheckIcon, CommentIcon, DiffAddedIcon, EyeIcon, FileDiffIcon, XCircleFillIcon } from '@primer/octicons-react';
import { Avatar, Label, RelativeTime, Stack, Timeline } from '@primer/react';
import '@primer/css/dist/markdown.css';
import { createContext, Fragment, type ReactNode, use, useMemo } from 'react';
import { useSessionStore } from '../../store/session-store';
import type { ConversationEntry } from '../../ipc/bindings/ConversationEntry';
import type { ConversationAuthor } from '../../ipc/bindings/ConversationAuthor';
import { AuthorTag } from '../author-tag';
import { SanitizedHtml } from '../sanitized-html';
import { isEntry, type Segment } from './collapse-to-events';
import { DiffView } from './diff-view';
import { EditedMark } from './edit-history';
import { markMentions } from './mark-mentions';
import { MinimizedComment } from './minimized-comment';
import { Link } from '../link';
import { sizedAvatarUrl } from '../sized-avatar-url';
import { parseDiffHunk } from './diff-hunk';
import { GHOST, NewDivider, segmentKey, type Expansion, focusProps, UNAVAILABLE_TEXT, HiddenRun, AccountName } from './timeline-parts';
import styles from './conversation-timeline.module.css';

const REVIEW_STATES: Record<string, { text: string; variant: 'success' | 'danger' | 'default'; icon: ReactNode }> = {
  APPROVED: { text: 'Approved', variant: 'success', icon: <CheckCircleFillIcon size={12} /> },
  CHANGES_REQUESTED: { text: 'Changes requested', variant: 'danger', icon: <XCircleFillIcon size={12} /> },
  COMMENTED: { text: 'Commented', variant: 'default', icon: <CommentIcon size={12} /> },
  DISMISSED: { text: 'Dismissed', variant: 'default', icon: <XCircleFillIcon size={12} /> },
  PENDING: { text: 'Pending', variant: 'default', icon: <CommentIcon size={12} /> },
};

const REVIEW_ACTIVITIES: Record<string, { text: string; variant?: 'success' | 'danger'; icon: ReactNode }> = {
  APPROVED: { text: 'approved these changes', variant: 'success', icon: <CheckIcon /> },
  CHANGES_REQUESTED: { text: 'requested changes', variant: 'danger', icon: <DiffAddedIcon /> },
  COMMENTED: { text: 'reviewed', icon: <EyeIcon /> },
};

function reviewState(raw: string) {
  return REVIEW_STATES[raw] ?? { text: raw.toLowerCase().replace(/_/g, ' '), variant: 'default' as const, icon: <FileDiffIcon size={12} /> };
}

export function reviewActivity(entry: ConversationEntry) {
  return entry.type === 'review' && entry.reviewState !== null ? (REVIEW_ACTIVITIES[entry.reviewState] ?? null) : null;
}

const PREVIOUS_REVIEW_STATES: Record<string, string> = {
  APPROVED: 'previously approved',
  CHANGES_REQUESTED: 'previously requested changes',
  COMMENTED: 'previously commented',
};

function MoreOnGithub({ href }: { href: string }) {
  return (
    <p className={styles.more}>
      <Link href={href} variant="inline">
        More on GitHub
      </Link>
    </p>
  );
}

/** Who opened the thread, whose comments get the "Author" tag. `null` when that isn't known. */
export const ThreadAuthorContext = createContext<ConversationAuthor | null>(null);

/** An author's tags close a comment's header, as on GitHub. */
function HeaderTags({ entry, author }: { entry: ConversationEntry; author: ConversationAuthor }) {
  const opener = use(ThreadAuthorContext);
  return (
    <Stack as="span" direction="horizontal" gap="condensed" className={styles.headerTags}>
      <AuthorTag association={author.association} />
      {entry.type !== 'post' && opener !== null && opener.login === author.login && opener.isBot === author.isBot && <Label variant="secondary">Author</Label>}
    </Stack>
  );
}

type SegmentContext = { htmlUrl: string; firstNewId: string | null; expansion: Expansion };

type CommentBoxProps = SegmentContext & { entry: ConversationEntry; childSegments: Segment[]; reviewCommentHeader?: boolean; headerAvatar?: boolean };

export function CommentBox({ entry, childSegments, htmlUrl, firstNewId, expansion, reviewCommentHeader = false, headerAvatar = false }: CommentBoxProps) {
  const author = entry.author ?? GHOST;
  const state = entry.reviewState === null || reviewCommentHeader ? null : reviewState(entry.reviewState);
  const previousState = entry.previousReviewState === null || reviewCommentHeader ? undefined : PREVIOUS_REVIEW_STATES[entry.previousReviewState];
  const login = useSessionStore((store) => store.session?.account?.login ?? null);
  const isReview = entry.type === 'review';
  // A review's own box holds only its comment. Its threads go below it, unless this box is the review activity's card, which draws them itself.
  const threadsBelow = isReview && !reviewCommentHeader;
  return (
    <>
      <div className={styles.box}>
        <MinimizedComment
          minimized={entry.minimized}
          header={
            <Stack direction="horizontal" wrap="wrap" align="center" gap="condensed" paddingBlock="condensed" paddingInline="normal" className={styles.boxHeader}>
              {/* The avatar beside the box takes over from 768px. This one is decorative: the login follows it. */}
              {headerAvatar && <Avatar loading="lazy" className={styles.headerAvatar} src={sizedAvatarUrl(author.avatarUrl)} size={24} alt="" />}
              <AccountName login={author.login} isBot={author.isBot} />
              {reviewCommentHeader ? <span>left a comment</span> : <RelativeTime date={new Date(entry.createdAt)} />}
              <EditedMark entry={entry} />
              {state && (
                <Label variant={state.variant}>
                  <span className={styles.stateLabel}>
                    {state.icon}
                    {state.text}
                  </span>
                </Label>
              )}
              {previousState !== undefined && <span>{previousState}</span>}
              <HeaderTags entry={entry} author={author} />
            </Stack>
          }
        >
          {entry.bodyHtml.trim() !== '' && <CommentBody html={entry.bodyHtml} login={login} />}
        </MinimizedComment>
        {!isReview && childSegments.length > 0 && (
          <ul className={styles.children} aria-label="Replies">
            {childSegments.map((segment) => (
              <ChildSegment key={segmentKey(segment)} segment={segment} firstNewId={firstNewId} expansion={expansion} />
            ))}
          </ul>
        )}
        {!isReview && entry.truncated && <MoreOnGithub href={htmlUrl} />}
      </div>
      {threadsBelow && <ReviewComments entry={entry} childSegments={childSegments} htmlUrl={htmlUrl} firstNewId={firstNewId} expansion={expansion} />}
    </>
  );
}

/**
 * Puts a short message where a comment image didn't load. A link around the image stays, since it opens the upload on
 * GitHub. The alt text comes from the comment, so it is only ever set as text.
 */
export function showImageFailed(image: HTMLImageElement) {
  const placeholder = document.createElement('span');
  placeholder.className = styles.imageFailed;
  placeholder.textContent = 'Image failed to load';
  // "image" is what GitHub writes for an upload nobody described.
  if (image.alt !== '' && image.alt.toLowerCase() !== 'image') {
    const description = document.createElement('span');
    description.className = styles.imageFailedAlt;
    description.textContent = `: ${image.alt}`;
    placeholder.append(description);
  }
  image.replaceWith(placeholder);
}

function CommentBody({ html, login, inThread = false }: { html: string; login: string | null; inThread?: boolean }) {
  const marked = useMemo(() => markMentions(html, login), [html, login]);
  return <SanitizedHtml className={inThread ? `markdown-body ${styles.markdown} ${styles.threadBody}` : `markdown-body ${styles.markdown}`} html={marked} />;
}

/** A review's comment threads, each its own box under the review's comment box, as on github.com. */
function ReviewComments({ entry, childSegments, htmlUrl, firstNewId, expansion }: SegmentContext & { entry: ConversationEntry; childSegments: Segment[] }) {
  return (
    <>
      {childSegments.length > 0 && (
        <ul className={styles.threads} aria-label="Review comments">
          {childSegments.map((segment) => (
            <ThreadSegment key={segmentKey(segment)} segment={segment} firstNewId={firstNewId} expansion={expansion} />
          ))}
        </ul>
      )}
      {entry.truncated && <MoreOnGithub href={htmlUrl} />}
    </>
  );
}

function ThreadSegment({ segment, firstNewId, expansion }: { segment: Segment; firstNewId: string | null; expansion: Expansion }) {
  switch (segment.kind) {
    case 'hidden':
      return (
        <li>
          <HiddenRun items={segment.items} onExpand={expansion.onExpand} />
        </li>
      );
    case 'unavailable':
      return (
        <li>
          <span className={styles.eventText}>{UNAVAILABLE_TEXT}</span>
        </li>
      );
    case 'shown': {
      const { item } = segment;
      if (!isEntry(item)) {
        throw new Error('A review holds only comments');
      }
      return (
        <li {...focusProps(item.id, expansion.focusId)}>
          {item.id === firstNewId && <NewDivider />}
          <ReviewThread entry={item} replies={segment.children} firstNewId={firstNewId} expansion={expansion} />
        </li>
      );
    }
  }
}

/** One thread: the file and diff once, then the first comment and its replies in a row, joined by a line between their avatars. */
function ReviewThread({ entry, replies, firstNewId, expansion }: { entry: ConversationEntry; replies: Segment[]; firstNewId: string | null; expansion: Expansion }) {
  return (
    <div className={styles.threadCard}>
      {entry.path && <code className={styles.path}>{entry.path}</code>}
      {entry.diffHunk && (
        <div className={styles.threadDiff}>
          <DiffView lines={parseDiffHunk(entry.diffHunk)} />
        </div>
      )}
      <ul className={styles.threadComments} aria-label="Thread">
        <ThreadComment entry={entry} />
        {replies.map((segment) => {
          if (segment.kind === 'hidden') {
            return (
              <li key={segmentKey(segment)}>
                <HiddenRun items={segment.items} onExpand={expansion.onExpand} />
              </li>
            );
          }
          if (segment.kind === 'unavailable' || !isEntry(segment.item)) {
            throw new Error('A thread holds only comments');
          }
          return <ThreadComment key={segment.item.id} entry={segment.item} focusId={expansion.focusId} isFirstNew={segment.item.id === firstNewId} />;
        })}
      </ul>
    </div>
  );
}

function ThreadComment({ entry, focusId = null, isFirstNew = false }: { entry: ConversationEntry; focusId?: string | null; isFirstNew?: boolean }) {
  const author = entry.author ?? GHOST;
  const login = useSessionStore((store) => store.session?.account?.login ?? null);
  return (
    <li {...(focusId === null && !isFirstNew ? {} : focusProps(entry.id, focusId))} className={styles.threadComment}>
      {isFirstNew && <NewDivider />}
      <div className={styles.threadItem}>
        <Avatar loading="lazy" className={styles.threadAvatar} src={sizedAvatarUrl(author.avatarUrl)} size={24} alt="" />
        <MinimizedComment
          minimized={entry.minimized}
          inThread
          header={
            <div className={styles.threadHeader}>
              <AccountName login={author.login} isBot={author.isBot} /> <RelativeTime date={new Date(entry.createdAt)} />
              <EditedMark entry={entry} />
              <HeaderTags entry={entry} author={author} />
            </div>
          }
        >
          {entry.bodyHtml.trim() !== '' && <CommentBody html={entry.bodyHtml} login={login} inThread />}
        </MinimizedComment>
      </div>
    </li>
  );
}

/** Team names in bold, joined as GitHub joins them: "a and b", or "a, b, and c". */
function TeamList({ teams }: { teams: string[] }) {
  const lastSeparator = teams.length > 2 ? ', and ' : ' and ';
  return teams.map((team, index) => (
    <Fragment key={team}>
      {index > 0 && (index === teams.length - 1 ? lastSeparator : ', ')}
      <span className={styles.identity}>{team}</span>
    </Fragment>
  ));
}

export function ReviewActivity({ entry, childSegments, htmlUrl, firstNewId, expansion, focusId, activity }: CommentBoxProps & { focusId: string | null; activity: NonNullable<ReturnType<typeof reviewActivity>> }) {
  const author = entry.author ?? GHOST;
  return (
    <Timeline.Item {...focusProps(entry.id, focusId)} className={styles.reviewItem}>
      <Timeline.Avatar className={styles.reviewAvatar}>
        <Avatar loading="lazy" src={sizedAvatarUrl(author.avatarUrl)} size={40} alt={author.login} />
      </Timeline.Avatar>
      <Timeline.Badge variant={activity.variant}>{activity.icon}</Timeline.Badge>
      <Timeline.Body className={styles.reviewBody}>
        <div>
          <AccountName login={author.login} isBot={author.isBot} />{' '}
          <span>
            {activity.text}
            {entry.onBehalfOf.length > 0 && (
              <>
                {' '}
                on behalf of <TeamList teams={entry.onBehalfOf} />
              </>
            )}{' '}
            <RelativeTime date={new Date(entry.createdAt)} />
          </span>
        </div>
        {(entry.bodyHtml.trim() !== '' || entry.minimized !== null) && (
          <div className={styles.reviewCard}>
            <CommentBox entry={entry} childSegments={[]} htmlUrl={htmlUrl} firstNewId={firstNewId} expansion={expansion} reviewCommentHeader headerAvatar />
          </div>
        )}
        <ReviewComments entry={entry} childSegments={childSegments} htmlUrl={htmlUrl} firstNewId={firstNewId} expansion={expansion} />
      </Timeline.Body>
    </Timeline.Item>
  );
}

function ChildSegment({ segment, firstNewId, expansion }: { segment: Segment; firstNewId: string | null; expansion: Expansion }) {
  switch (segment.kind) {
    case 'hidden':
      return (
        <li>
          <HiddenRun items={segment.items} onExpand={expansion.onExpand} />
        </li>
      );
    case 'unavailable':
      return (
        <li>
          <span className={styles.eventText}>{UNAVAILABLE_TEXT}</span>
        </li>
      );
    case 'shown': {
      const { item } = segment;
      if (isEntry(item)) {
        return <ThreadComment entry={item} focusId={expansion.focusId} isFirstNew={item.id === firstNewId} />;
      }
      throw new Error('Only an entry is ever nested');
    }
  }
}
