import { GitCommitIcon, MarkGithubIcon, RepoPushIcon } from '@primer/octicons-react';
import { Avatar, Timeline } from '@primer/react';
import type { CheckRollupState } from '../../ipc/bindings/CheckRollupState';
import type { ConversationCommit } from '../../ipc/bindings/ConversationCommit';
import type { ConversationAuthor } from '../../ipc/bindings/ConversationAuthor';
import { CommitCheckMark } from './commit-check-mark';
import { Link } from '../link';
import { sizedAvatarUrl } from '../sized-avatar-url';
import { EventAvatar, focusProps, GHOST } from './timeline-parts';
import styles from './conversation-timeline.module.css';

/** One commit pushed to a pull request: its author (the account's avatar, else GitHub's default avatar named by the commit's author line), its headline, and its short hash, the last two linking to the commit. */
export function CommitLine({
  commit,
  author,
  authorName,
  checkState = null,
}: {
  commit: { url: string; headline: string; abbreviatedOid: string; repository?: string | null };
  author: ConversationAuthor | null;
  authorName: string | null;
  checkState?: CheckRollupState | null;
}) {
  return (
    <span className={styles.commitLine}>
      {author !== null ? (
        <Avatar loading="lazy" src={sizedAvatarUrl(author.avatarUrl)} size={20} alt={author.login} />
      ) : (
        <span role="img" aria-label={authorName ?? 'Unknown author'} title={authorName ?? undefined} className={styles.defaultAvatar}>
          <MarkGithubIcon size={14} />
        </span>
      )}
      <Link href={commit.url} variant="muted" className={styles.commitHeadline}>
        {commit.headline}
      </Link>
      <span className={styles.commitEnd}>
        <CommitCheckMark state={checkState} />
        <Link href={commit.url} variant="muted" className={styles.sha}>
          {commit.repository == null ? '' : `${commit.repository}@`}
          {commit.abbreviatedOid}
        </Link>
      </span>
    </span>
  );
}

/** GitHub's "added N commits" heading over a run of commits. A single commit has none. */
export function CommitsHeading({ author, avatarUrl, count }: { author: string | null; avatarUrl: string | null; count: number }) {
  return (
    <Timeline.Item className={styles.eventItem}>
      <Timeline.Badge>
        <RepoPushIcon />
      </Timeline.Badge>
      <Timeline.Body>
        <span className={styles.eventText}>
          <EventAvatar url={avatarUrl} />
          <span className={styles.identity}>{author ?? GHOST.login}</span> added {count} commits
        </span>
      </Timeline.Body>
    </Timeline.Item>
  );
}

/** The first commit of a run is a full timeline item, as on GitHub. The commits after it are condensed: a small badge and tighter spacing. */
export function CommitRow({ commit, headCommit, focusId, condensed }: { commit: ConversationCommit; headCommit: HeadCommit | null; focusId: string | null; condensed: boolean }) {
  // A saved result goes stale, because a finished check doesn't move the thread's update time.
  const checkState = headCommit?.oid.startsWith(commit.abbreviatedOid) ? headCommit.state : commit.checkState;
  return (
    <Timeline.Item {...focusProps(commit.id, focusId)} condensed={condensed} className={styles.eventItem}>
      <Timeline.Badge>
        <GitCommitIcon />
      </Timeline.Badge>
      <Timeline.Body>
        <CommitLine commit={commit} author={commit.author} authorName={commit.authorName} checkState={checkState} />
      </Timeline.Body>
    </Timeline.Item>
  );
}

/** The pull request's head commit and its current overall check result. A `null` state means it has no checks. */
export type HeadCommit = { oid: string; state: CheckRollupState | null };
