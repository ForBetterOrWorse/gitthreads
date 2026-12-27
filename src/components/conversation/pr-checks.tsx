import { AlertFillIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, DotFillIcon, SkipIcon, StopIcon, XCircleFillIcon } from '@primer/octicons-react';
import type { Icon } from '@primer/octicons-react';
import { Button, IconButton, Label, Stack, VisuallyHidden } from '@primer/react';
import { SkeletonText } from '@primer/react/experimental';
import { useEffect, useId, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { Check } from '../../ipc/bindings/Check';
import type { PullRequestChecks } from '../../ipc/bindings/PullRequestChecks';
import { type FetchError, useGithubFetch } from '../../hooks/use-github-fetch';
import { useRevisionWhileVisible } from '../../hooks/use-revision-while-visible';
import { fetchPrChecks } from '../../ipc/commands';
import { type ActionId, type DescribableError, describeGithubError } from '../feedback/github-errors';
import type { MessageAction } from '../feedback/message';
import { MessageBanner } from '../feedback/message-banner';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { CheckItem } from './check-item';
import { NewDivider } from './conversation-timeline';
import type { Tone } from './check-item';
import type { HeadCommit } from './conversation-timeline';
import { ExternalLink } from './external-link';
import { categoryCounts, categoryOf, checkLabel, countsLine, groupChecks, resultText, summaryHeading } from './pr-checks-groups';
import type { CheckCategory, CheckGroup } from './pr-checks-groups';
import styles from './pr-checks.module.css';
import { revealInScrollParent } from './reveal-in-scroll-parent';

const RING_CLASS: Record<Tone, string> = { success: styles.ringSuccess, danger: styles.ringDanger, muted: styles.ringMuted, attention: styles.ringAttention };

const APPEARANCE: Record<CheckCategory, { Icon: Icon; tone: Tone }> = {
  failing: { Icon: XCircleFillIcon, tone: 'danger' },
  cancelled: { Icon: StopIcon, tone: 'muted' },
  inProgress: { Icon: DotFillIcon, tone: 'attention' },
  skipped: { Icon: SkipIcon, tone: 'muted' },
  neutral: { Icon: SkipIcon, tone: 'muted' },
  successful: { Icon: CheckIcon, tone: 'success' },
};

const RING_RADIUS = 14;
const RING_CENTER = 16;
const RING_GAP = 3;

/** Arcs sized by each category's share of the checks. The heading and counts say the state, so the ring is decoration. */
function StatusRing({ checks }: { checks: Check[] }) {
  const counts = categoryCounts(checks);
  const gap = counts.length > 1 ? RING_GAP : 0;
  let start = 0;
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className={styles.ring}>
      {counts.map(({ category, count }) => {
        const share = (count / checks.length) * 100;
        const dash = share - gap;
        const offset = -start;
        start += share;
        return (
          <circle
            key={category}
            cx={RING_CENTER}
            cy={RING_CENTER}
            r={RING_RADIUS}
            pathLength={100}
            strokeDasharray={`${dash} ${100 - dash}`}
            strokeDashoffset={offset}
            transform={`rotate(-90 ${RING_CENTER} ${RING_CENTER})`}
            className={`${styles.arc} ${RING_CLASS[APPEARANCE[category].tone]}`}
          />
        );
      })}
    </svg>
  );
}

/** The result beside the title ("Failing after 2m") says the same in words, so the icon is decoration. */
function CheckRow({ check }: { check: Check }) {
  return (
    <CheckItem
      icon={APPEARANCE[categoryOf(check)]}
      fromWorkflow={check.workflowName !== null}
      title={checkLabel(check)}
      url={check.url}
      result={resultText(check)}
      trailing={check.isRequired ? <Label variant="secondary">Required</Label> : undefined}
    />
  );
}

/** When the user opens a section, scrolls just enough to show it down to the bottom of the checks box. Does nothing if it already fits, and skips the first render. */
function useRevealOnExpand<T extends HTMLElement>(expanded: boolean, boxRef: RefObject<HTMLDivElement | null>) {
  const ref = useRef<T>(null);
  const wasExpanded = useRef(expanded);
  useEffect(() => {
    if (expanded && !wasExpanded.current) {
      revealInScrollParent(ref.current!, boxRef.current!);
    }
    wasExpanded.current = expanded;
  }, [expanded, boxRef]);
  return ref;
}

function CheckGroupSection({ group, boxRef }: { group: CheckGroup; boxRef: RefObject<HTMLDivElement | null> }) {
  const [expanded, setExpanded] = useState(group.id === 'failing');
  const listId = useId();
  const listRef = useRevealOnExpand<HTMLUListElement>(expanded, boxRef);
  return (
    <div className={styles.group}>
      <Button variant="invisible" size="small" trailingAction={expanded ? ChevronDownIcon : ChevronRightIcon} aria-expanded={expanded} aria-controls={listId} onClick={() => setExpanded(!expanded)}>
        {group.title}
      </Button>
      <ul id={listId} ref={listRef} hidden={!expanded} className={styles.list}>
        {group.checks.map((check, index) => (
          <CheckRow key={index} check={check} />
        ))}
      </ul>
    </div>
  );
}

function ChecksBox({ checks }: { checks: PullRequestChecks }) {
  const [expanded, setExpanded] = useState(true);
  const bodyId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRevealOnExpand<HTMLDivElement>(expanded, boxRef);
  const hidden = checks.totalCount - checks.checks.length;
  const hasChecks = checks.checks.length > 0;
  return (
    <div ref={boxRef} className={styles.box}>
      {hasChecks && (
        <>
          <Stack direction="horizontal" align="center" gap="normal" padding="normal">
            <StatusRing checks={checks.checks} />
            <span className={styles.summary}>
              <span className={styles.heading}>{summaryHeading(checks.state, checks.checks)}</span>
              <span className={styles.counts}>{countsLine(checks.checks)}</span>
            </span>
            <IconButton icon={expanded ? ChevronDownIcon : ChevronRightIcon} variant="invisible" aria-label="PR checks details" aria-expanded={expanded} aria-controls={bodyId} onClick={() => setExpanded(!expanded)} />
          </Stack>
          <div id={bodyId} ref={bodyRef} hidden={!expanded} className={styles.body}>
            {groupChecks(checks.checks).map((group) => (
              <CheckGroupSection key={group.id} group={group} boxRef={boxRef} />
            ))}
            {hidden > 0 && (
              <p className={styles.more}>
                Showing {checks.checks.length} of {checks.totalCount} checks. <ExternalLink url={checks.checksUrl}>See all checks on GitHub</ExternalLink>
              </p>
            )}
          </div>
        </>
      )}
      {checks.mergeConflicts && (
        <Stack direction="horizontal" align="center" gap="normal" padding="normal" className={hasChecks ? styles.conflictSeparated : undefined}>
          <span className={styles.conflictIcon} aria-hidden="true">
            <AlertFillIcon size={16} />
          </span>
          <span className={styles.heading}>This branch has conflicts that must be resolved</span>
        </Stack>
      )}
    </div>
  );
}

const CHECKS_CHANGED_TEXT = 'PR checks changed since you last read';

function isLaterThan(time: string | null, since: string): boolean {
  return time !== null && Date.parse(time) > Date.parse(since);
}

type PrChecksProps = {
  className?: string;
  threadId: string;
  /** The thread's update time. When it moves, the checks are fetched again. */
  updatedAt: string;
  /** Where "Open on GitHub" goes when the checks can't load. */
  checksUrl: string;
  /** The pane's "new since" anchor, or `null` when a timeline item already carries the divider or the thread was read at open. */
  changedSince?: string | null;
  /** Called with an error that describes the whole pull request (access lost, deleted, restricted), and with `null` once it clears. The section shows nothing for it. Must stay the same function while the thread is open. */
  onPullRequestError: (error: FetchError | null) => void;
  /** Called with the head commit and its overall result once the checks answer, and with `null` when they fail. Must stay the same function while the thread is open. */
  onHeadCommit: (headCommit: HeadCommit | null) => void;
  /** Called with the thread's id when the checks answer says that its conversation changed since it was fetched. It may come after another thread opened. */
  onConversationOutdated: (threadId: string) => void;
  /** Errors that the app and pane banners above already state, so the section doesn't say the same reason again. */
  statedAbove: DescribableError[];
};

/** These describe the pull request, not its checks, so the pane shows them and the section leaves no empty label behind. */
function describesPullRequest(error: FetchError): boolean {
  return error.kind === 'forbidden' || error.kind === 'notFound' || error.kind === 'restricted';
}

/** Fetches the pull request's current checks when it mounts and again when the thread updates, held while the window is hidden. It stores none of them. */
export function PrChecks({ className, threadId, updatedAt, checksUrl, changedSince = null, onPullRequestError, onHeadCommit, onConversationOutdated, statedAbove }: PrChecksProps) {
  async function fetchChecks(id: string): Promise<PullRequestChecks> {
    const answer = await fetchPrChecks(id);
    // Rust reports a change once, because it drops the saved copy then. So the pane is told here, even when the answer comes too late to show.
    if (answer.conversationOutdated) {
      onConversationOutdated(id);
    }
    return answer;
  }
  const { data, error, waitingForSignIn, loading, autoRetryAt, retriesUsedUp, retry, retriedByReader } = useGithubFetch(threadId, fetchChecks, { fetchName: 'prChecks', revision: useRevisionWhileVisible(threadId, updatedAt) });
  const sectionRef = useRef<HTMLElement>(null);
  const messageRef = useRef<HTMLElement>(null);

  const pullRequestError = error !== null && describesPullRequest(error) ? error : null;
  const sectionError = pullRequestError === null ? error : null;

  useEffect(() => {
    if (pullRequestError === null) {
      return;
    }
    onPullRequestError(pullRequestError);
    return () => onPullRequestError(null);
  }, [pullRequestError, onPullRequestError]);

  // A failed read keeps the old data, which is no longer current.
  const answered = error === null && !waitingForSignIn ? data : null;
  const headOid = answered?.headRefOid ?? null;
  const headState = answered?.state ?? null;
  useEffect(() => {
    if (headOid === null) {
      return;
    }
    onHeadCommit({ oid: headOid, state: headState });
    return () => onHeadCommit(null);
  }, [headOid, headState, onHeadCommit]);

  const entry =
    sectionError === null ? null : describeGithubError(sectionError, { target: 'prChecks', itemType: 'PullRequest' }, { authMethod: null, contentShown: false, savedCopy: false, autoRetryAt, retriesUsedUp, canUseToken: false, statedAbove });
  if (sectionError !== null && entry === null) {
    throw new Error(`The catalog has no entry for a ${sectionError.kind} PR checks error.`);
  }

  // After the reader's Try again the focus move says what happened, so only a failure the reader didn't ask for is announced.
  useAnnounceOnShow(entry && !retriedByReader ? [entry.title, entry.description].filter((text) => text !== null).join(' ') : null);

  useEffect(() => {
    if (entry !== null && retriedByReader) {
      messageRef.current?.focus();
    }
  }, [entry, retriedByReader]);

  function toAction(id: ActionId): MessageAction {
    switch (id) {
      case 'retry':
        return {
          label: 'Try again',
          // The message and its button unmount while the retry runs, so focus moves to the section first.
          onClick: () => {
            sectionRef.current?.focus();
            retry();
          },
        };
      case 'openOnGithub':
        return { label: 'Open on GitHub', link: { url: checksUrl } };
      case 'useToken':
        throw new Error('PR checks never offer Use a token.');
    }
  }

  // A pull request whose head commit has no checks and no conflicts has nothing to show.
  if (pullRequestError !== null || (entry === null && !loading && data !== null && data.checks.length === 0 && !data.mergeConflicts)) {
    return null;
  }

  let content;
  if (entry !== null) {
    content = <MessageBanner ref={messageRef} message={{ title: entry.title, description: entry.description, variant: entry.variant, icon: entry.icon, action: entry.action === null ? undefined : toAction(entry.action) }} />;
  } else if (loading || data === null) {
    content = (
      <div role="status">
        <VisuallyHidden>Loading PR checks</VisuallyHidden>
        <SkeletonText lines={2} aria-hidden="true" />
      </div>
    );
  } else {
    content = <ChecksBox checks={data} />;
  }

  // A failed refetch keeps the old data, which the divider must not describe.
  const changed = entry === null && changedSince !== null && data !== null && data.checks.some((check) => isLaterThan(check.completedAt, changedSince) || isLaterThan(check.startedAt, changedSince));

  return (
    <>
      {changed && <NewDivider label={CHECKS_CHANGED_TEXT} />}
      <section ref={sectionRef} tabIndex={-1} aria-label="PR checks" className={className}>
        {content}
      </section>
    </>
  );
}
