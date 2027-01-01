import { AlertFillIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, ClockIcon, DotFillIcon, GitMergeIcon, GitPullRequestDraftIcon, SkipIcon, StackRemoveIcon, StopIcon, XCircleFillIcon, XIcon } from '@primer/octicons-react';
import type { Icon } from '@primer/octicons-react';
import { Label, Stack, VisuallyHidden } from '@primer/react';
import { SkeletonText } from '@primer/react/experimental';
import { useEffect, useId, useRef, useState } from 'react';
import type { TransitionEvent } from 'react';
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
import { NewDivider } from './timeline-parts';
import type { Tone } from './check-item';
import type { HeadCommit } from './commit-rows';
import { ExternalLink } from './external-link';
import { categoryOf, checkLabel, countsLine, groupChecks, overallResult, resultText, summaryHeading } from './pr-checks-groups';
import type { CheckCategory, CheckGroup, OverallResult } from './pr-checks-groups';
import styles from './pr-checks.module.css';
import { revealInScrollParent } from './reveal-in-scroll-parent';
import { StackSection } from './stack-box';
import type { StackReport } from './stack-box';

const APPEARANCE: Record<CheckCategory, { Icon: Icon; tone: Tone }> = {
  failing: { Icon: XCircleFillIcon, tone: 'danger' },
  cancelled: { Icon: StopIcon, tone: 'muted' },
  inProgress: { Icon: DotFillIcon, tone: 'attention' },
  expected: { Icon: DotFillIcon, tone: 'attention' },
  skipped: { Icon: SkipIcon, tone: 'muted' },
  neutral: { Icon: SkipIcon, tone: 'muted' },
  successful: { Icon: CheckIcon, tone: 'success' },
};

/** Unfinished checks show an empty ring, with no icon in it. */
const RESULT_APPEARANCE: Record<OverallResult, { Icon: Icon | null; className: string }> = {
  passed: { Icon: CheckIcon, className: styles.statusSuccess },
  failing: { Icon: XIcon, className: styles.statusDanger },
  pending: { Icon: null, className: styles.statusPending },
};

/** The result beside the title ("Failing after 2m") says the same in words, so the icon is decoration. */
function CheckRow({ check }: { check: Check }) {
  return (
    <CheckItem
      icon={APPEARANCE[categoryOf(check)]}
      fromWorkflow={check.workflowName !== null || check.status === 'expected'}
      title={checkLabel(check)}
      url={check.url}
      result={resultText(check)}
      trailing={check.isRequired ? <Label variant="secondary">Required</Label> : undefined}
    />
  );
}

function CheckRows({ checks }: { checks: Check[] }) {
  return checks.map((check, index) => <CheckRow key={index} check={check} />);
}

/** The checks with one result, under a heading that hides and shows them. */
function CollapsibleGroup({ checks }: { checks: Check[] }) {
  const [expanded, setExpanded] = useState(true);
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const wasExpanded = useRef(expanded);

  useEffect(() => {
    if (expanded && !wasExpanded.current) {
      revealInScrollParent(listRef.current!, listRef.current!);
    }
    wasExpanded.current = expanded;
  }, [expanded]);

  return (
    <>
      <button type="button" aria-expanded={expanded} aria-controls={listId} onClick={() => setExpanded(!expanded)} className={styles.groupHeader}>
        {countsLine(checks)}
        {expanded ? <ChevronDownIcon size={16} /> : <ChevronRightIcon size={16} />}
      </button>
      <ul id={listId} ref={listRef} hidden={!expanded} className={styles.list}>
        <CheckRows checks={checks} />
      </ul>
    </>
  );
}

/** With a single group, the box's header already gives its count, so the group gets no heading. */
function CheckGroups({ groups }: { groups: CheckGroup[] }) {
  if (groups.length === 1) {
    return (
      <ul className={styles.list}>
        <CheckRows checks={groups[0].checks} />
      </ul>
    );
  }
  return groups.map(({ category, checks }) => <CollapsibleGroup key={category} checks={checks} />);
}

/** Something other than a check that decides whether or when the pull request merges. */
function MergeNotice({ icon: NoticeIcon, title, description }: { icon: Icon; title: string; description?: string }) {
  return (
    <Stack direction="horizontal" align={description === undefined ? 'center' : 'start'} gap="condensed" padding="normal" className={styles.notice}>
      <span className={styles.noticeIcon} aria-hidden="true">
        <NoticeIcon size={16} />
      </span>
      <div className={styles.summary}>
        <span className={styles.heading}>{title}</span>
        {description !== undefined && <span className={styles.counts}>{description}</span>}
      </div>
    </Stack>
  );
}

/** A draft gives its own reason, so it is never also blocked by another one. The inbox row's draft state can be older than the stack's. */
function isBlockedByDraft(checks: PullRequestChecks, isDraft: boolean): boolean {
  return !isDraft && checks.stack !== null && checks.stack.entries.some((entry) => entry.isCurrent && entry.blockedByDraft);
}

/** Everything that decides whether the pull request can merge, in one box: its checks, what blocks it, and its stack or, outside a stack, its auto-merge. A stack marks auto-merge on its own rows. */
function ChecksBox({ checks, isDraft, workflowsNeedApproval }: { checks: PullRequestChecks; isDraft: boolean; workflowsNeedApproval: boolean }) {
  const [expanded, setExpanded] = useState(true);
  const bodyId = useId();
  const headingId = useId();
  const countsId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const wasExpanded = useRef(expanded);
  const hidden = checks.totalCount - checks.checks.length;
  const hasChecks = checks.checks.length > 0;
  const result = overallResult(checks.state, checks.checks);
  const blockedByDraft = isBlockedByDraft(checks, isDraft);
  const { Icon: ResultIcon, className: resultClass } = RESULT_APPEARANCE[result];

  // With reduced motion the body opens at once and no transition ends, so this reveals it. Otherwise the body has no height yet, and handleTransitionEnd reveals it.
  useEffect(() => {
    if (expanded && !wasExpanded.current) {
      revealInScrollParent(bodyRef.current!, boxRef.current!);
    }
    wasExpanded.current = expanded;
  }, [expanded]);

  function handleTransitionEnd(event: TransitionEvent<HTMLDivElement>) {
    if (expanded && event.propertyName === 'grid-template-rows') {
      revealInScrollParent(bodyRef.current!, boxRef.current!);
    }
  }

  return (
    <div className={styles.boxWrapper}>
      {hasChecks && (
        <span className={`${styles.tile} ${result === 'passed' && !isDraft && !blockedByDraft ? styles.statusSuccess : styles.tileNeutral}`} aria-hidden="true">
          <GitMergeIcon size={24} />
        </span>
      )}
      <div ref={boxRef} className={styles.box}>
        {hasChecks && (
          <>
            <button type="button" aria-labelledby={headingId} aria-describedby={countsId} aria-expanded={expanded} aria-controls={bodyId} onClick={() => setExpanded(!expanded)} className={styles.header}>
              <span className={`${styles.statusIcon} ${resultClass}`} aria-hidden="true">
                {ResultIcon !== null && <ResultIcon size={16} />}
              </span>
              <span className={styles.summary}>
                <span id={headingId} className={styles.heading}>
                  {summaryHeading(result)}
                </span>
                <span id={countsId} className={styles.counts}>
                  {countsLine(checks.checks)}
                </span>
              </span>
              {expanded ? <ChevronDownIcon size={16} className={styles.chevron} /> : <ChevronRightIcon size={16} className={styles.chevron} />}
            </button>
            <div id={bodyId} ref={bodyRef} data-expanded={expanded} aria-hidden={!expanded} inert={!expanded} onTransitionEnd={handleTransitionEnd} className={styles.body}>
              <div className={styles.bodyClip}>
                <div className={styles.bodyContent}>
                  <CheckGroups groups={groupChecks(checks.checks)} />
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
        {workflowsNeedApproval && <MergeNotice icon={AlertFillIcon} title="Workflows need your approval" description="GitHub runs them after you approve them on the pull request's page." />}
        {checks.mergeConflicts && <MergeNotice icon={AlertFillIcon} title="This branch has conflicts that must be resolved" />}
        {isDraft && <MergeNotice icon={GitPullRequestDraftIcon} title="This pull request is still a work in progress" description="Draft pull requests can't be merged." />}
        {blockedByDraft && <MergeNotice icon={StackRemoveIcon} title="This pull request can't be merged yet" description="A pull request below it in the stack is still a draft." />}
        {checks.stack !== null && (
          <div className={styles.stack}>
            <StackSection stack={checks.stack} result={hasChecks ? result : null} />
          </div>
        )}
        {checks.stack === null && checks.autoMerge && <MergeNotice icon={ClockIcon} title="Auto-merge enabled" description="This pull request will automatically merge when it meets the merge requirements." />}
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
  /** `false` on a merged or closed pull request, whose checks can no longer block anything. They still load, because the answer also reports the head commit's result, an outdated conversation, and lost access. */
  shown: boolean;
  /** A draft can't merge, so the section says so even when the head commit has no checks. */
  isDraft?: boolean;
  /** GitHub holds the head commit's workflows until the user approves them. They have no checks until then, so the section says so even when the head commit has none. */
  workflowsNeedApproval?: boolean;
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
  /** Called with the stack of a merged or closed pull request, whose section isn't shown, once the checks answer, and with `null` when they fail. Must stay the same function while the thread is open. */
  onStack: (report: StackReport | null) => void;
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
export function PrChecks({ className, shown, isDraft = false, workflowsNeedApproval = false, threadId, updatedAt, checksUrl, changedSince = null, onPullRequestError, onHeadCommit, onStack, onConversationOutdated, statedAbove }: PrChecksProps) {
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
  const sectionError = shown && pullRequestError === null ? error : null;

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

  const stack = answered?.stack ?? null;
  const result = answered === null || answered.checks.length === 0 ? null : overallResult(answered.state, answered.checks);
  useEffect(() => {
    if (stack === null || shown) {
      return;
    }
    onStack({ stack, result });
    return () => onStack(null);
  }, [stack, result, shown, onStack]);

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

  // An open pull request that has no checks, held workflows, conflicts, stack, or auto-merge has nothing to show.
  if (!shown || pullRequestError !== null || (entry === null && !loading && data !== null && data.checks.length === 0 && !data.mergeConflicts && !data.autoMerge && data.stack === null && !isDraft && !workflowsNeedApproval)) {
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
    content = <ChecksBox checks={data} isDraft={isDraft} workflowsNeedApproval={workflowsNeedApproval} />;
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
