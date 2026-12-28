import { AlertFillIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, DotFillIcon, GitMergeIcon, SkipIcon, StopIcon, XCircleFillIcon } from '@primer/octicons-react';
import type { Icon } from '@primer/octicons-react';
import { Label, Stack, VisuallyHidden } from '@primer/react';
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
import { categoryOf, checkLabel, countsLine, resultText, summaryHeading } from './pr-checks-groups';
import type { CheckCategory } from './pr-checks-groups';
import styles from './pr-checks.module.css';
import { revealInScrollParent } from './reveal-in-scroll-parent';

const APPEARANCE: Record<CheckCategory, { Icon: Icon; tone: Tone }> = {
  failing: { Icon: XCircleFillIcon, tone: 'danger' },
  cancelled: { Icon: StopIcon, tone: 'muted' },
  inProgress: { Icon: DotFillIcon, tone: 'attention' },
  skipped: { Icon: SkipIcon, tone: 'muted' },
  neutral: { Icon: SkipIcon, tone: 'muted' },
  successful: { Icon: CheckIcon, tone: 'success' },
};

function StatusIcon({ state, checks }: { state: PullRequestChecks['state']; checks: Check[] }) {
  if (state === 'success') {
    return (
      <span className={`${styles.statusIcon} ${styles.statusSuccess}`} aria-hidden="true">
        <CheckIcon size={16} />
      </span>
    );
  }
  if (checks.some((check) => categoryOf(check) === 'failing')) {
    return (
      <span className={`${styles.statusIcon} ${styles.statusDanger}`} aria-hidden="true">
        <XCircleFillIcon size={16} />
      </span>
    );
  }
  return (
    <span className={`${styles.statusIcon} ${styles.statusAttention}`} aria-hidden="true">
      <DotFillIcon size={16} />
    </span>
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

function ChecksBox({ checks }: { checks: PullRequestChecks }) {
  const [expanded, setExpanded] = useState(true);
  const bodyId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRevealOnExpand<HTMLDivElement>(expanded, boxRef);
  const hidden = checks.totalCount - checks.checks.length;
  const hasChecks = checks.checks.length > 0;
  const tone = checks.state === 'success' ? styles.statusSuccess : checks.checks.some((check) => categoryOf(check) === 'failing') ? styles.statusDanger : styles.statusAttention;
  return (
    <div className={styles.boxWrapper}>
      {hasChecks && (
        <span className={`${styles.tile} ${tone}`} aria-hidden="true">
          <GitMergeIcon size={24} />
        </span>
      )}
      <div ref={boxRef} className={`${styles.box} ${hasChecks && checks.state === 'success' ? styles.boxSuccess : ''}`}>
        {hasChecks && (
          <>
            <button type="button" aria-label="PR checks details" aria-expanded={expanded} aria-controls={bodyId} onClick={() => setExpanded(!expanded)} className={styles.header}>
              <StatusIcon state={checks.state} checks={checks.checks} />
              <span className={styles.summary}>
                <span className={styles.heading}>{summaryHeading(checks.state, checks.checks)}</span>
                <span className={styles.counts}>{countsLine(checks.checks)}</span>
              </span>
              {expanded ? <ChevronDownIcon size={16} className={styles.chevron} /> : <ChevronRightIcon size={16} className={styles.chevron} />}
            </button>
            <div id={bodyId} ref={bodyRef} data-expanded={expanded} aria-hidden={!expanded} inert={!expanded} className={styles.body}>
              <div className={styles.bodyClip}>
                <div className={styles.bodyContent}>
                  <ul className={styles.list}>
                    {checks.checks.map((check, index) => (
                      <CheckRow key={index} check={check} />
                    ))}
                  </ul>
                  {hidden > 0 && (
                    <p className={styles.more}>
                      Showing {checks.checks.length} of {checks.totalCount} checks. <ExternalLink url={checks.checksUrl}>See all checks on GitHub</ExternalLink>
                    </p>
                  )}
                </div>
              </div>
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
