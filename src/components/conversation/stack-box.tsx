import { ClockIcon, NoEntryFillIcon } from '@primer/octicons-react';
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
    <li className={styles.row} data-state={entry.state} data-blocked={entry.blockedByDraft} aria-current={entry.isCurrent ? 'true' : undefined}>
      <span className={styles.rail}>{entry.blockedByDraft ? <NoEntryFillIcon size={12} className={styles.blockedIcon} /> : <ToneIcon icon={visual.icon} tone={visual.tone} />}</span>
      <div className={styles.content}>
        <div className={styles.text}>
          <div className={styles.title}>{entry.isCurrent ? entry.title : <ExternalLink url={entry.url}>{entry.title}</ExternalLink>}</div>
          <div className={styles.meta}>{`#${entry.number} · ${entry.headRefName}`}</div>
        </div>
        {(visual.state !== null || check !== null || entry.blockedByDraft || entry.autoMerge) && (
          <div className={styles.status}>
            {/* The icons come first, so the state pills line up at the end of the rows. */}
            {check !== null && <ToneIcon icon={check.icon} tone={check.tone} label={check.label} />}
            {entry.autoMerge && <ToneIcon icon={ClockIcon} tone="muted" label="Auto-merge on" />}
            {entry.state === 'merged' && (
              <Label variant="done" className={`${styles.pill} ${styles.pillMerged}`}>
                Merged
              </Label>
            )}
            {entry.state === 'closed' && (
              <Label variant="danger" className={`${styles.pill} ${styles.pillClosed}`}>
                Closed
              </Label>
            )}
            {entry.isDraft && (
              <Label variant="secondary" className={`${styles.pill} ${styles.pillDraft}`}>
                Draft
              </Label>
            )}
            {entry.blockedByDraft && (
              <Label variant="attention" className={`${styles.pill} ${styles.pillBlocked}`}>
                Blocked downstack
              </Label>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

/** Every pull request of the stack, top first, then the branch the stack merges into. It has no border, so it can sit inside another box. */
export function StackSection({ stack, result }: StackReport) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className={styles.section}>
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

/** The stack in a box of its own, for a pull request whose conversation doesn't end with a box that says how it ended. */
export function StackBox({ stack, result, className }: StackReport & { className: string }) {
  const currentMerged = stack.entries.some((entry) => entry.isCurrent && entry.state === 'merged');
  return (
    <div className={`${styles.box} ${currentMerged ? styles.boxDone : ''} ${className}`}>
      <StackSection stack={stack} result={result} />
    </div>
  );
}
