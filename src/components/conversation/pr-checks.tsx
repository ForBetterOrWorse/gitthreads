import { CheckIcon, ChevronDownIcon, ChevronRightIcon, DotFillIcon, LinkExternalIcon, SkipIcon, StopIcon, XCircleFillIcon } from '@primer/octicons-react';
import type { Icon } from '@primer/octicons-react';
import { Banner, Button, IconButton, Label, Stack, VisuallyHidden } from '@primer/react';
import { SkeletonText } from '@primer/react/experimental';
import { useEffect, useId, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { Check } from '../../ipc/bindings/Check';
import type { ConversationError } from '../../ipc/bindings/ConversationError';
import type { PullRequestChecks } from '../../ipc/bindings/PullRequestChecks';
import { fetchPrChecks, isConversationError, openLink } from '../../ipc/commands';
import { useSessionStore } from '../../store/session-store';
import { useSyncStore } from '../../store/sync-store';
import { useAnnounceOnShow } from '../live-region/use-announce-on-show';
import { CheckItem } from './check-item';
import { NewDivider } from './conversation-timeline';
import type { Tone } from './check-item';
import { ExternalLink } from './external-link';
import { CHECKS_FAILED_TITLE, describeChecksFailure } from './pr-checks-failure';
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
  return (
    <div ref={boxRef} className={styles.box}>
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
    </div>
  );
}

const CHECKS_CHANGED_TEXT = 'PR checks changed since you last read';

function isLaterThan(time: string | null, since: string): boolean {
  return time !== null && Date.parse(time) > Date.parse(since);
}

type PrChecksProps = {
  threadId: string;
  /** Where "Open on GitHub" goes when the checks can't load. */
  checksUrl: string;
  /** The pane's "new since" anchor, or `null` when a timeline item already carries the divider or the thread was read at open. */
  changedSince?: string | null;
};

type Result = { threadId: string; afterRetry: boolean } & ({ checks: PullRequestChecks; error?: undefined } | { checks?: undefined; error: ConversationError });
type Attempt = { count: number; byReader: boolean };

/** Fetches the pull request's current checks every time it mounts and keeps none of them. */
export function PrChecks({ threadId, checksUrl, changedSince = null }: PrChecksProps) {
  const [result, setResult] = useState<Result | null>(null);
  const [attempt, setAttempt] = useState<Attempt>({ count: 0, byReader: false });
  const offline = useSyncStore((state) => state.syncStatus?.state === 'offline');
  const wasOffline = useRef(offline);
  const authMethod = useSessionStore((state) => state.session?.authMethod ?? null);
  const sectionRef = useRef<HTMLElement>(null);
  const bannerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let stale = false;
    fetchPrChecks(threadId).then(
      (checks) => {
        if (!stale) {
          setResult({ threadId, checks, afterRetry: attempt.byReader });
        }
      },
      (reason: unknown) => {
        if (!isConversationError(reason)) {
          throw reason;
        }
        if (!stale) {
          setResult({ threadId, error: reason, afterRetry: attempt.byReader });
        }
      }
    );
    return () => {
      stale = true;
    };
  }, [threadId, attempt]);

  const loaded = result?.threadId === threadId ? result : null;

  const retry = () => {
    // The banner and its button unmount below, so focus moves to the section first.
    sectionRef.current?.focus();
    setResult(null);
    setAttempt((previous) => ({ count: previous.count + 1, byReader: true }));
  };

  useEffect(() => {
    const cameBackOnline = wasOffline.current && !offline;
    wasOffline.current = offline;
    if (cameBackOnline && loaded?.error?.kind === 'offline') {
      setResult(null);
      setAttempt((previous) => ({ count: previous.count + 1, byReader: false }));
    }
  }, [offline, loaded]);

  useEffect(() => {
    if (loaded?.error && loaded.afterRetry) {
      bannerRef.current?.focus();
    }
  }, [loaded]);

  // After a retry the focus move says what happened, so only a failure the reader didn't ask for is announced.
  useAnnounceOnShow(loaded?.error && !loaded.afterRetry ? `${CHECKS_FAILED_TITLE} ${describeChecksFailure(loaded.error, authMethod).description}` : null);

  let content;
  if (loaded === null) {
    content = (
      <div role="status">
        <VisuallyHidden>Loading PR checks</VisuallyHidden>
        <SkeletonText lines={2} aria-hidden="true" />
      </div>
    );
  } else if (loaded.error) {
    const failure = describeChecksFailure(loaded.error, authMethod);
    content = (
      <Banner
        ref={bannerRef}
        title={CHECKS_FAILED_TITLE}
        variant={failure.variant}
        primaryAction={failure.action === 'retry' ? <Banner.PrimaryAction onClick={retry}>Try again</Banner.PrimaryAction> : undefined}
        secondaryAction={
          failure.action === 'openOnGithub' ? (
            <Banner.SecondaryAction trailingVisual={LinkExternalIcon} onClick={() => void openLink(checksUrl)}>
              Open on GitHub
            </Banner.SecondaryAction>
          ) : undefined
        }
      >
        <Banner.Description>{failure.description}</Banner.Description>
      </Banner>
    );
  } else if (loaded.checks.checks.length === 0) {
    content = <p className={styles.message}>The latest commit has no checks.</p>;
  } else {
    content = <ChecksBox checks={loaded.checks} />;
  }

  const changed = changedSince !== null && loaded?.checks !== undefined && loaded.checks.checks.some((check) => isLaterThan(check.completedAt, changedSince) || isLaterThan(check.startedAt, changedSince));

  return (
    <>
      {changed && <NewDivider label={CHECKS_CHANGED_TEXT} />}
      <section ref={sectionRef} tabIndex={-1} aria-label="PR checks">
        {content}
      </section>
    </>
  );
}
