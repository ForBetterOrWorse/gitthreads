import { AlertIcon, CheckCircleFillIcon, MarkGithubIcon, SkipIcon, SquareFillIcon, StopIcon, WorkflowIcon, XCircleFillIcon } from '@primer/octicons-react';
import { BranchName, Button, Heading, RelativeTime, Stack } from '@primer/react';
import { Blankslate } from '@primer/react/experimental';
import type { Icon } from '@primer/octicons-react';
import { useId } from 'react';
import type { CiConclusion } from '../../ipc/bindings/CiConclusion';
import type { CiJob } from '../../ipc/bindings/CiJob';
import type { CiRun } from '../../ipc/bindings/CiRun';
import type { CiRunDetails } from '../../ipc/bindings/CiRunDetails';
import type { CiRunOutcome } from '../../ipc/bindings/CiRunOutcome';
import { CheckItem } from './check-item';
import type { Tone } from './check-item';
import { ExternalLink, openExternal } from './external-link';
import styles from './ci-run-view.module.css';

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
      return 'All checks were successful';
    case 'failure':
      return 'Some checks were not successful';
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

/** The icon names the outcome for screen readers. The result beside the title says it in words only when there is one, and a job with no conclusion has neither. */
function JobRow({ workflowName, job }: { workflowName: string; job: CiJob }) {
  return (
    <CheckItem
      icon={job.conclusion === null ? null : appearance(job.conclusion)}
      iconLabel={job.conclusion === null ? undefined : outcomeWord(job.conclusion)}
      title={
        <>
          <strong>{workflowName}</strong> / {job.name}
        </>
      }
      url={job.htmlUrl}
      result={job.conclusion === null ? null : formatOutcome(job.conclusion, job.startedAt, job.completedAt)}
      detail={job.failedStep === null ? undefined : <span className={styles.step}>Failed step: {job.failedStep}</span>}
    />
  );
}

/** Follows GitHub's email for a workflow run: the summary and one button in a centered top section, then a list of checks, each with its outcome icon. */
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
        <Button variant="primary" size="small" leadingVisual={MarkGithubIcon} onClick={() => openExternal(details.htmlUrl)}>
          Open on GitHub
        </Button>
      </Stack>
      {/* A run that failed at startup never started a job. */}
      {details.totalJobs > 0 && (
        <ul className={styles.list} aria-label="Checks">
          {details.jobs.map((job, index) => (
            <JobRow key={index} workflowName={ciRun.workflowName} job={job} />
          ))}
          {hidden > 0 && (
            <li className={styles.more}>
              <ExternalLink url={details.htmlUrl}>
                + {hidden} more {hidden === 1 ? 'check' : 'checks'} on GitHub
              </ExternalLink>
            </li>
          )}
        </ul>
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
        <Blankslate.PrimaryAction {...({ leadingVisual: MarkGithubIcon } as object)} onClick={() => openExternal(ciRun.runsUrl)}>
          Open on GitHub
        </Blankslate.PrimaryAction>
      </Blankslate>
    </Stack>
  );
}
