import { BranchName, Label } from '@primer/react';
import { useId } from 'react';
import type { StackEntry } from '../../ipc/bindings/StackEntry';
import type { ThreadCheckStatus } from '../../ipc/bindings/ThreadCheckStatus';
import { CHECK_VISUALS, pullRequestVisual, ToneIcon } from '../thread-list/subject-icon';
import { Title } from '../title';
import { ExternalLink } from './external-link';
import type { StackReport } from './pr-checks';
import type { OverallResult } from './pr-checks-groups';
import styles from './stack-box.module.css';

const RESULT_STATUS: Record<OverallResult, ThreadCheckStatus> = { passed: 'passing', failing: 'failing', pending: 'running' };

function StackRow({ entry, checkStatus }: { entry: StackEntry; checkStatus: ThreadCheckStatus | null }) {
  const visual = pullRequestVisual(entry.state, entry.isDraft);
  const check = entry.state !== 'open' || checkStatus === null ? null : CHECK_VISUALS[checkStatus];
  return (
    <li className={styles.row} data-state={entry.state} aria-current={entry.isCurrent ? 'true' : undefined}>
      <span className={styles.rail}>
        <ToneIcon icon={visual.icon} tone={visual.tone} />
      </span>
      <div className={styles.content}>
        <div className={styles.text}>
          <div className={styles.title}>{entry.isCurrent ? entry.title : <ExternalLink url={entry.url}>{entry.title}</ExternalLink>}</div>
          <div className={styles.meta}>{`#${entry.number} · ${entry.headRefName}`}</div>
        </div>
        {(visual.state !== null || check !== null) && (
          <div className={styles.status}>
            {entry.state === 'merged' && <Label variant="done">Merged</Label>}
            {entry.state === 'closed' && <Label variant="danger">Closed</Label>}
            {entry.isDraft && <Label variant="secondary">Draft</Label>}
            {check !== null && (
              <span className={styles.check}>
                <ToneIcon icon={check.icon} tone={check.tone} />
                {check.label}
              </span>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

/** Every pull request of the stack, top first, then the branch the stack merges into. */
export function StackBox({ stack, result, className }: StackReport & { className: string }) {
  const headingId = useId();
  const currentMerged = stack.entries.some((entry) => entry.isCurrent && entry.state === 'merged');
  return (
    <section aria-labelledby={headingId} className={`${styles.box} ${currentMerged ? styles.boxDone : ''} ${className}`}>
      <Title level="box" as="h3" id={headingId} className={styles.heading}>
        <ExternalLink url={stack.url}>{`Stack #${stack.number}`}</ExternalLink>
      </Title>
      <ol className={styles.list}>
        {stack.entries.map((entry) => (
          // The current row takes the result the PR checks section shows, which counts expected checks, so the two can't disagree.
          <StackRow key={entry.number} entry={entry} checkStatus={entry.isCurrent ? (result === null ? null : RESULT_STATUS[result]) : entry.checkStatus} />
        ))}
        <li className={styles.row}>
          <span className={styles.rail}>
            <span className={styles.ring} aria-hidden="true" />
          </span>
          <div className={styles.content}>
            <BranchName as="span" className={styles.base}>
              {stack.baseRefName}
            </BranchName>
          </div>
        </li>
      </ol>
    </section>
  );
}
