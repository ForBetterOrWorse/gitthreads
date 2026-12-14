import {
  AlertIcon,
  BellIcon,
  CommentDiscussionIcon,
  GitCommitIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  IssueClosedIcon,
  IssueOpenedIcon,
  MailIcon,
  SkipIcon,
  TagIcon,
  WorkflowIcon,
  type Icon,
} from '@primer/octicons-react';
import { Checkbox, Label, RelativeTime } from '@primer/react';
import type { ChangeEvent, CSSProperties, KeyboardEvent, MouseEvent } from 'react';
import { ATTENTION_LABELS } from '../../inbox/build-nav-tree';
import type { ListItem } from '../../inbox/select-items';
import type { SubjectType } from '../../ipc/bindings/SubjectType';
import type { Thread } from '../../ipc/bindings/Thread';
import type { TriageKind } from '../../store/inbox-store';
import { RowActions } from './row-actions';
import styles from './thread-row.module.css';

/** Pixel height of one row. Matches the `block-size` in `thread-row.module.css` (48px + 8px tokens). */
export const ROW_HEIGHT = 56;

const SUBJECT_ICONS: Record<SubjectType, Icon> = {
  Issue: IssueOpenedIcon,
  PullRequest: GitPullRequestIcon,
  Discussion: CommentDiscussionIcon,
  Release: TagIcon,
  Commit: GitCommitIcon,
  CheckSuite: WorkflowIcon,
  WorkflowRun: WorkflowIcon,
  RepositoryVulnerabilityAlert: AlertIcon,
  RepositoryDependabotAlertsThread: AlertIcon,
  RepositoryInvitation: MailIcon,
  Other: BellIcon,
};

type SubjectVisual = { icon: Icon; tone: 'muted' | 'open' | 'done' | 'closed'; state: string | null };

/** Pull requests and closed issues use GitHub's state icons and colors: green for an open pull request or issue, gray with its own icon for a draft, purple for merged and completed, red for a closed pull request, gray for every other closed issue. Everything else keeps its subject icon. */
function subjectVisual(thread: Thread): SubjectVisual {
  if (thread.subjectType === 'PullRequest' && thread.isDraft) {
    return { icon: GitPullRequestDraftIcon, tone: 'muted', state: 'Draft' };
  }
  if (thread.subjectType === 'PullRequest' && thread.subjectState === 'open') {
    return { icon: GitPullRequestIcon, tone: 'open', state: null };
  }
  if (thread.subjectType === 'Issue' && thread.subjectState === 'open') {
    return { icon: IssueOpenedIcon, tone: 'open', state: null };
  }
  if (thread.subjectType === 'PullRequest' && thread.subjectState === 'merged') {
    return { icon: GitMergeIcon, tone: 'done', state: 'Merged' };
  }
  if (thread.subjectType === 'PullRequest' && thread.subjectState === 'closed') {
    return { icon: GitPullRequestClosedIcon, tone: 'closed', state: 'Closed' };
  }
  if (thread.subjectType === 'Issue' && thread.subjectState === 'closed') {
    if (thread.closeReason === 'not-planned') {
      return { icon: SkipIcon, tone: 'muted', state: 'Closed as not planned' };
    }
    if (thread.closeReason === 'duplicate') {
      return { icon: SkipIcon, tone: 'muted', state: 'Closed as duplicate' };
    }
    if (thread.closeReason === 'completed') {
      return { icon: IssueClosedIcon, tone: 'done', state: 'Completed' };
    }
    // GitHub gave no reason, so the issue may not have been addressed: gray like not planned and duplicate.
    return { icon: IssueClosedIcon, tone: 'muted', state: 'Closed' };
  }
  return { icon: SUBJECT_ICONS[thread.subjectType], tone: 'muted', state: null };
}

const UNITS: { unit: Intl.RelativeTimeFormatUnit; seconds: number }[] = [
  { unit: 'year', seconds: 31_536_000 },
  { unit: 'month', seconds: 2_592_000 },
  { unit: 'day', seconds: 86_400 },
  { unit: 'hour', seconds: 3_600 },
  { unit: 'minute', seconds: 60 },
];

/** Plain-text relative time for the row's accessible name. */
export function formatRelative(iso: string): string {
  const elapsed = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  const formatter = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  for (const { unit, seconds } of UNITS) {
    if (Math.abs(elapsed) >= seconds) {
      return formatter.format(-Math.trunc(elapsed / seconds), unit);
    }
  }
  return 'just now';
}

/** "review_requested" becomes "Review requested". */
export function formatReason(reason: string): string {
  const text = reason.replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

type ThreadRowProps = {
  item: ListItem;
  /** Zero-based position, exposed as `aria-rowindex`. */
  index: number;
  /** Vertical position in pixels, applied through the `--row-offset` custom property. */
  offset: number;
  showRepoName: boolean;
  /** The parent Need attention view lists one thread once per category, so each row names its category. */
  showCategory?: boolean;
  open: boolean;
  /** The one row (and its controls) in the tab order. */
  tabbable: boolean;
  selected: boolean;
  /** `range` is true when Shift was held for the click. */
  onToggleSelect: (key: string, range: boolean) => void;
  registerRow: (key: string, element: HTMLElement | null) => void;
  onOpen: (key: string) => void;
  /** Row-level key handling (`j`/`k`, arrows, `Enter`) lives in `ThreadList`. */
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onFocusRow: (key: string) => void;
  /** Why GitHub is unavailable (offline or a rate limit), or `null`. The actions that need GitHub follow it. */
  unavailableReason: string | null;
  onAction: (kind: TriageKind, key: string) => void;
  /** Rows slide to a new offset instead of jumping while the list changes. */
  sliding?: boolean;
  /** The row was inserted by a sync and fades in. */
  entering?: boolean;
  /** A decorative copy of a row that just left the view, kept briefly so it can fade out. */
  exiting?: boolean;
};

export function ThreadRow({
  item,
  index,
  offset,
  showRepoName,
  showCategory = false,
  open,
  tabbable,
  selected,
  onToggleSelect,
  registerRow,
  onOpen,
  onKeyDown,
  onFocusRow,
  unavailableReason,
  onAction,
  sliding = false,
  entering = false,
  exiting = false,
}: ThreadRowProps) {
  const { thread, attention } = item;
  const unread = attention ? attention.unread : thread.unread;
  const category = showCategory && attention ? ATTENTION_LABELS[attention.category] : null;
  const { icon: SubjectIcon, tone, state } = subjectVisual(thread);
  const label = [unread ? 'Unread' : null, state, thread.number === null ? thread.title : `${thread.title} #${thread.number}`, category, thread.repoFullName, formatRelative(attention ? attention.latestEventAt : thread.updatedAt)]
    .filter(Boolean)
    .join(', ');
  const position = { '--row-offset': `${offset}px` } as CSSProperties;

  function handleClick(event: MouseEvent<HTMLDivElement>) {
    // A click in the row's action menu bubbles here through React's tree, though the menu renders outside the row.
    if (!event.currentTarget.contains(event.target as Node) || (event.target as HTMLElement).closest('input, button, a')) {
      return;
    }
    onOpen(item.key);
  }

  function handleSelectChange(event: ChangeEvent<HTMLInputElement>) {
    const click = event.nativeEvent;
    onToggleSelect(item.key, click instanceof MouseEvent && click.shiftKey);
  }

  function handleFocus() {
    onFocusRow(item.key);
  }

  const interactive = exiting
    ? { 'aria-hidden': true, inert: true }
    : {
        ref: (element: HTMLDivElement | null) => registerRow(item.key, element),
        role: 'row',
        'aria-label': label,
        'aria-rowindex': index + 1,
        'aria-current': open ? ('true' as const) : undefined,
        'aria-selected': selected,
        'data-item-key': item.key,
        tabIndex: tabbable ? 0 : -1,
        onClick: handleClick,
        onFocus: handleFocus,
        onKeyDown,
      };

  return (
    <div {...interactive} data-unread={unread} data-selected={selected} data-sliding={sliding} data-entering={entering} data-exiting={exiting} className={styles.row} style={position}>
      <div role="gridcell" className={styles.cell}>
        <Checkbox aria-label={`Select ${thread.title}`} checked={selected} onChange={handleSelectChange} tabIndex={tabbable ? 0 : -1} />
      </div>
      <div role="gridcell" className={`${styles.cell} ${styles.content}`}>
        <span className={styles.dot} data-testid={unread ? 'unread-dot' : undefined} aria-hidden="true" />
        <SubjectIcon className={styles.icon} data-tone={tone} />
        <div className={styles.text}>
          <div className={styles.titleLine}>
            <div title={thread.title} className={styles.title}>
              {thread.title}
            </div>
            {thread.number === null ? null : <span className={styles.number}>{`#${thread.number}`}</span>}
          </div>
          {showRepoName ? (
            <div className={category === null ? styles.meta : `${styles.meta} ${styles.labeledMeta}`}>
              <span className={styles.repo}>{thread.repoFullName}</span>
              {category === null ? null : <Label variant="secondary">{category}</Label>}
            </div>
          ) : null}
        </div>
      </div>
      <div role="gridcell" className={`${styles.cell} ${styles.trailing}`}>
        <span className={styles.time}>
          <RelativeTime date={new Date(attention ? attention.latestEventAt : thread.updatedAt)} />
        </span>
        <div className={styles.actions}>
          <RowActions thread={thread} attention={attention} tabbable={tabbable} unavailableReason={unavailableReason} onAction={onAction} />
        </div>
      </div>
    </div>
  );
}
