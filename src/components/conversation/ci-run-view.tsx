import { AlertIcon, CheckCircleFillIcon, MarkGithubIcon, SkipIcon, SquareFillIcon, StopIcon, XCircleFillIcon } from '@primer/octicons-react';
import { BranchName, Button, Heading, Link, RelativeTime, Stack } from '@primer/react';
import { Blankslate } from '@primer/react/experimental';
import { useId, type ComponentType, type ReactNode } from 'react';
import type { CiConclusion } from '../../ipc/bindings/CiConclusion';
import type { CiJob } from '../../ipc/bindings/CiJob';
import type { CiRun } from '../../ipc/bindings/CiRun';
import type { CiRunDetails } from '../../ipc/bindings/CiRunDetails';
import { openLink } from '../../ipc/commands';
import { showOpenFailure } from './open-on-github';
import styles from './ci-run-view.module.css';

type Tone = 'success' | 'danger' | 'muted' | 'attention';

const TONE_CLASS: Record<Tone, string> = { success: styles.success, danger: styles.danger, muted: styles.muted, attention: styles.attention };

function appearance(conclusion: CiConclusion): { Icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' }>; tone: Tone } {
  switch (conclusion) {
    case 'success':
      return { Icon: CheckCircleFillIcon, tone: 'success' };
    case 'failure':
    case 'timedOut':
      return { Icon: XCircleFillIcon, tone: 'danger' };
    case 'cancelled':
      return { Icon: StopIcon, tone: 'muted' };
    case 'skipped':
      return { Icon: SkipIcon, tone: 'muted' };
    case 'neutral':
      return { Icon: SquareFillIcon, tone: 'muted' };
    case 'actionRequired':
      return { Icon: AlertIcon, tone: 'attention' };
  }
}

function outcomeWord(conclusion: CiConclusion): string {
  switch (conclusion) {
    case 'success':
      return 'Succeeded';
    case 'failure':
      return 'Failed';
    case 'neutral':
      return 'Finished';
    case 'cancelled':
      return 'Cancelled';
    case 'skipped':
      return 'Skipped';
    case 'timedOut':
      return 'Timed out';
    case 'actionRequired':
      return 'Needs action';
  }
}

function runSummary(conclusion: CiConclusion): string {
  switch (conclusion) {
    case 'success':
      return 'All jobs were successful';
    case 'failure':
      return 'Some jobs were not successful';
    case 'neutral':
      return 'Run finished';
    case 'cancelled':
      return 'Run was cancelled';
    case 'skipped':
      return 'Run was skipped';
    case 'timedOut':
      return 'Run timed out';
    case 'actionRequired':
      return 'Run needs action';
  }
}

function plural(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

/** "1 minute and 36 seconds". Returns `null` when a time is missing or the end is before the start. */
export function formatDuration(startedAt: string | null, completedAt: string | null): string | null {
  if (startedAt === null || completedAt === null) {
    return null;
  }
  const total = Math.round((Date.parse(completedAt) - Date.parse(startedAt)) / 1000);
  if (!(total >= 0)) {
    return null;
  }
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const parts = [hours > 0 && plural(hours, 'hour'), minutes > 0 && plural(minutes, 'minute'), (seconds > 0 || total === 0) && plural(seconds, 'second')].filter((part): part is string => part !== false);
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** "Succeeded in 1 minute and 36 seconds", or just the outcome word when there is no duration to show. */
export function formatOutcome(conclusion: CiConclusion, startedAt: string | null, completedAt: string | null): string {
  const word = outcomeWord(conclusion);
  const duration = conclusion === 'skipped' ? null : formatDuration(startedAt, completedAt);
  return duration === null ? word : `${word} in ${duration}`;
}

function open(url: string) {
  openLink(url).catch(() => showOpenFailure(url));
}

/** A real link, so it reads as one, that opens in the system browser instead of navigating the webview. */
function ExternalLink({ url, className, children }: { url: string; className?: string; children: ReactNode }) {
  return (
    <Link
      href={url}
      className={className}
      onClick={(event) => {
        event.preventDefault();
        open(url);
      }}
    >
      {children}
    </Link>
  );
}

function StatusIcon({ conclusion }: { conclusion: CiConclusion | null }) {
  if (conclusion === null) {
    return <span className={styles.icon} />;
  }
  const { Icon, tone } = appearance(conclusion);
  return <Icon aria-hidden="true" className={`${styles.icon} ${TONE_CLASS[tone]}`} />;
}

function JobRow({ job }: { job: CiJob }) {
  return (
    <Stack as="li" direction="horizontal" align="start" gap="condensed" paddingBlock="condensed" paddingInline="normal" className={styles.row}>
      <StatusIcon conclusion={job.conclusion} />
      <Stack gap="none" className={styles.jobText}>
        <ExternalLink url={job.htmlUrl} className={styles.jobName}>
          {job.name}
        </ExternalLink>
        {job.conclusion !== null && <span className={styles.detail}>{formatOutcome(job.conclusion, job.startedAt, job.completedAt)}</span>}
        {job.failedStep !== null && <span className={styles.detail}>Failed step: {job.failedStep}</span>}
      </Stack>
    </Stack>
  );
}

function FoundRun({ ciRun, details }: { ciRun: CiRun; details: CiRunDetails }) {
  const hidden = details.totalJobs - details.jobs.length;
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className={styles.box}>
      <Stack direction="horizontal" justify="space-between" align="start" gap="normal" wrap="wrap" padding="normal" className={styles.boxHeader}>
        <Stack direction="horizontal" align="start" gap="condensed" className={styles.summary}>
          <StatusIcon conclusion={ciRun.conclusion} />
          <Stack gap="condensed">
            <Heading as="h2" variant="small" id={headingId}>
              {ciRun.workflowName}: {runSummary(ciRun.conclusion)}
            </Heading>
            <span className={styles.detail}>
              Run #{details.runNumber} on <BranchName as="span">{ciRun.branch}</BranchName> · <span className={styles.sha}>{details.headSha.slice(0, 7)}</span> {details.commitHeadline}
              {details.startedAt !== null && (
                <>
                  {' '}
                  · Started <RelativeTime date={new Date(details.startedAt)} />
                </>
              )}
            </span>
          </Stack>
        </Stack>
        <Button variant="primary" size="small" leadingVisual={MarkGithubIcon} onClick={() => open(details.htmlUrl)}>
          Open on GitHub
        </Button>
      </Stack>
      <ul className={styles.jobs}>
        {details.jobs.map((job, index) => (
          <JobRow key={index} job={job} />
        ))}
        {hidden > 0 && (
          <Stack as="li" gap="none" paddingBlock="condensed" paddingInline="normal" className={styles.row}>
            <ExternalLink url={details.htmlUrl} className={styles.detail}>
              + {hidden} more {hidden === 1 ? 'job' : 'jobs'} on GitHub
            </ExternalLink>
          </Stack>
        )}
      </ul>
    </section>
  );
}

/** A CI notification's title with its branch in code style. The list can hold a newer title than the loaded conversation until it refetches, so a title that doesn't end with this branch shows as it is. */
export function CiRunTitle({ title, branch }: { title: string; branch: string }) {
  const suffix = ` for ${branch} branch`;
  if (!title.endsWith(suffix)) {
    return title;
  }
  return (
    <>
      {title.slice(0, -suffix.length)} for <BranchName as="span">{branch}</BranchName> branch
    </>
  );
}

type CiRunViewProps = {
  ciRun: CiRun;
};

export function CiRunView({ ciRun }: CiRunViewProps) {
  const { result } = ciRun;
  if (result.kind === 'found') {
    return <FoundRun ciRun={ciRun} details={result} />;
  }
  // No workflow run, or more than one, matches the notification. Either way the reader sees the same thing. The header's title already names the workflow and branch.
  return (
    <Stack justify="center" gap="none" className={styles.centered}>
      <Blankslate size="small">
        <Blankslate.Heading>Details for this notification aren&apos;t available</Blankslate.Heading>
        {/* PrimaryAction passes its props to Primer's Button, but its types leave out leadingVisual. */}
        <Blankslate.PrimaryAction {...({ leadingVisual: MarkGithubIcon } as object)} onClick={() => open(ciRun.runsUrl)}>
          Open on GitHub
        </Blankslate.PrimaryAction>
      </Blankslate>
    </Stack>
  );
}
