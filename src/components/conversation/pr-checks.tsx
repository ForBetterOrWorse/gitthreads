import { CheckIcon, ChevronDownIcon, ChevronRightIcon, DotFillIcon, MarkGithubIcon, SkipIcon, StopIcon, XCircleFillIcon } from '@primer/octicons-react';
import type { Icon } from '@primer/octicons-react';
import { Button, IconButton, Label, Stack, VisuallyHidden } from '@primer/react';
import { SkeletonText } from '@primer/react/experimental';
import { useEffect, useId, useRef, useState } from 'react';
import type { Check } from '../../ipc/bindings/Check';
import type { PullRequestChecks } from '../../ipc/bindings/PullRequestChecks';
import { fetchPrChecks } from '../../ipc/commands';
import { ExternalLink } from './external-link';
import { categoryCounts, categoryOf, checkLabel, countsLine, groupChecks, resultText, summaryHeading } from './pr-checks-groups';
import type { CheckCategory, CheckGroup } from './pr-checks-groups';
import styles from './pr-checks.module.css';

type Tone = 'success' | 'danger' | 'muted' | 'attention';

const TONE_CLASS: Record<Tone, string> = { success: styles.success, danger: styles.danger, muted: styles.muted, attention: styles.attention };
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

/** The result beside it ("Failing after 2m") says the same in words, so the icon is decoration. */
function CheckRow({ check }: { check: Check }) {
  const { Icon, tone } = APPEARANCE[categoryOf(check)];
  const label = checkLabel(check);
  return (
    <li className={styles.row}>
      <Stack direction="horizontal" align="center" gap="condensed">
        <Icon size={16} aria-hidden="true" className={TONE_CLASS[tone]} />
        {check.workflowName !== null && (
          <span className={styles.app} aria-hidden="true">
            <MarkGithubIcon size={16} />
          </span>
        )}
        <span className={styles.main}>
          {check.url === null ? (
            <span className={styles.name}>{label}</span>
          ) : (
            <ExternalLink url={check.url} className={styles.link}>
              {label}
            </ExternalLink>
          )}{' '}
          <span className={styles.result}>{resultText(check)}</span>
        </span>
        {check.isRequired && <Label variant="secondary">Required</Label>}
      </Stack>
    </li>
  );
}

/** When the user opens a section, scrolls just enough to show all of it. Does nothing if it already fits, and skips the first render. */
function useRevealOnExpand<T extends HTMLElement>(expanded: boolean) {
  const ref = useRef<T>(null);
  const wasExpanded = useRef(expanded);
  useEffect(() => {
    if (expanded && !wasExpanded.current) {
      ref.current?.scrollIntoView({ block: 'nearest' });
    }
    wasExpanded.current = expanded;
  }, [expanded]);
  return ref;
}

function CheckGroupSection({ group }: { group: CheckGroup }) {
  const [expanded, setExpanded] = useState(group.id === 'failing');
  const listId = useId();
  const listRef = useRevealOnExpand<HTMLUListElement>(expanded);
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
  const bodyRef = useRevealOnExpand<HTMLDivElement>(expanded);
  const hidden = checks.totalCount - checks.checks.length;
  return (
    <div className={styles.box}>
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
          <CheckGroupSection key={group.id} group={group} />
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

type PrChecksProps = {
  threadId: string;
};

/** Fetches the pull request's current checks every time it mounts and keeps none of them. */
export function PrChecks({ threadId }: PrChecksProps) {
  const [result, setResult] = useState<{ threadId: string; checks: PullRequestChecks | null } | null>(null);

  useEffect(() => {
    let stale = false;
    fetchPrChecks(threadId).then(
      (checks) => {
        if (!stale) {
          setResult({ threadId, checks });
        }
      },
      () => {
        if (!stale) {
          setResult({ threadId, checks: null });
        }
      }
    );
    return () => {
      stale = true;
    };
  }, [threadId]);

  const loaded = result?.threadId === threadId ? result : null;
  let content;
  if (loaded === null) {
    content = (
      <div role="status">
        <VisuallyHidden>Loading PR checks</VisuallyHidden>
        <SkeletonText lines={2} aria-hidden="true" />
      </div>
    );
  } else if (loaded.checks === null) {
    content = <p className={styles.message}>Couldn&apos;t load PR checks. They&apos;ll load the next time you open this pull request.</p>;
  } else if (loaded.checks.checks.length === 0) {
    content = <p className={styles.message}>The latest commit has no checks.</p>;
  } else {
    content = <ChecksBox checks={loaded.checks} />;
  }

  return <section aria-label="PR checks">{content}</section>;
}
