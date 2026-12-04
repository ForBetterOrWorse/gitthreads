import { AlertIcon, CheckCircleFillIcon, MarkGithubIcon, SkipIcon, SquareFillIcon, StopIcon, WorkflowIcon, XCircleFillIcon } from '@primer/octicons-react';
import { BranchName, Button, Heading, Link, RelativeTime, Stack } from '@primer/react';
import { Blankslate } from '@primer/react/experimental';
import type { Icon } from '@primer/octicons-react';
import { useId, type ReactNode } from 'react';
import type { CiConclusion } from '../../ipc/bindings/CiConclusion';
import type { CiJob } from '../../ipc/bindings/CiJob';
import type { CiRun } from '../../ipc/bindings/CiRun';
import type { CiRunDetails } from '../../ipc/bindings/CiRunDetails';
import type { CiRunOutcome } from '../../ipc/bindings/CiRunOutcome';
import { openLink } from '../../ipc/commands';
import { showOpenFailure } from './open-on-github';
import styles from './ci-run-view.module.css';

type Tone = 'success' | 'danger' | 'muted' | 'attention';

const TONE_CLASS: Record<Tone, string> = { success: styles.success, danger: styles.danger, muted: styles.muted, attention: styles.attention };

function appearance(conclusion: CiConclusion): { Icon: Icon; tone: Tone } {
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

function runSummary(outcome: CiRunOutcome): string {
  switch (outcome) {
    case 'success':
      return 'All jobs were successful';
    case 'failure':
      return 'Some jobs were not successful';
    case 'startupFailure':
      return 'Workflow run failed at startup';
    case 'cancelled':
      return 'Workflow run was cancelled';
    case 'skipped':
      return 'Workflow run was skipped';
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

/** The icon names the outcome for screen readers, since it is the only thing in the Status column. */
function StatusIcon({ conclusion }: { conclusion: CiConclusion }) {
  const { Icon, tone } = appearance(conclusion);
  return <Icon size={24} aria-label={outcomeWord(conclusion)} className={TONE_CLASS[tone]} />;
}

function JobRow({ workflowName, job }: { workflowName: string; job: CiJob }) {
  return (
    <tr>
      <td className={styles.statusCell}>{job.conclusion !== null && <StatusIcon conclusion={job.conclusion} />}</td>
      <td>
        <Stack gap="none">
          <ExternalLink url={job.htmlUrl} className={styles.jobName}>
            <strong>{workflowName}</strong> / {job.name}
          </ExternalLink>
          {job.conclusion !== null && <span>{formatOutcome(job.conclusion, job.startedAt, job.completedAt)}</span>}
          {job.failedStep !== null && <span className={styles.step}>Failed step: {job.failedStep}</span>}
        </Stack>
      </td>
    </tr>
  );
}

/** Follows GitHub's email for a workflow run: the summary and one button in a centered top section, then a Status and Job table. */
function FoundRun({ ciRun, details }: { ciRun: CiRun; details: CiRunDetails }) {
  const hidden = details.totalJobs - details.jobs.length;
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className={styles.box}>
      <Stack align="center" gap="normal" padding="spacious" className={styles.top}>
        <WorkflowIcon size={32} aria-hidden="true" className={styles.workflowIcon} />
        <Stack align="center" gap="condensed">
          <Heading as="h2" variant="medium" id={headingId}>
            {ciRun.workflowName}: {runSummary(ciRun.outcome)}
          </Heading>
          <span className={styles.detail}>
            Run #{details.runNumber} · <span className={styles.sha}>{details.headSha.slice(0, 7)}</span> {details.commitHeadline}
            {details.startedAt !== null && (
              <>
                {' '}
                · Started <RelativeTime date={new Date(details.startedAt)} />
              </>
            )}
          </span>
        </Stack>
        <Button variant="primary" size="small" leadingVisual={MarkGithubIcon} onClick={() => open(details.htmlUrl)}>
          Open on GitHub
        </Button>
      </Stack>
      {/* A run that failed at startup never started a job. */}
      {details.totalJobs > 0 && (
        <table className={styles.jobs}>
          <thead>
            <tr>
              <th scope="col" className={styles.statusCell}>
                Status
              </th>
              <th scope="col">Job</th>
            </tr>
          </thead>
          <tbody>
            {details.jobs.map((job, index) => (
              <JobRow key={index} workflowName={ciRun.workflowName} job={job} />
            ))}
            {hidden > 0 && (
              <tr>
                <td />
                <td>
                  <ExternalLink url={details.htmlUrl}>
                    + {hidden} more {hidden === 1 ? 'job' : 'jobs'} on GitHub
                  </ExternalLink>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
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
  // No workflow run, or more than one, matches the notification. Either way the reader sees the same thing: the summary the found view would lead with, and no jobs.
  return (
    <Stack justify="center" gap="none" className={styles.centered}>
      <Blankslate size="small">
        <Blankslate.Heading>
          {ciRun.workflowName}: {runSummary(ciRun.outcome)}
        </Blankslate.Heading>
        <Blankslate.Description>Details for this notification aren&apos;t available.</Blankslate.Description>
        {/* PrimaryAction passes its props to Primer's Button, but its types leave out leadingVisual. */}
        <Blankslate.PrimaryAction {...({ leadingVisual: MarkGithubIcon } as object)} onClick={() => open(ciRun.runsUrl)}>
          Open on GitHub
        </Blankslate.PrimaryAction>
      </Blankslate>
    </Stack>
  );
}
