import { CheckIcon, DotFillIcon, XIcon } from '@primer/octicons-react';
import type { Icon } from '@primer/octicons-react';
import type { CheckRollupState } from '../../ipc/bindings/CheckRollupState';
import styles from './check-item.module.css';

const MARKS: Partial<Record<CheckRollupState, { Icon: Icon; tone: string; label: string }>> = {
  success: { Icon: CheckIcon, tone: styles.success, label: 'All checks have passed' },
  failure: { Icon: XIcon, tone: styles.danger, label: 'Some checks were not successful' },
  error: { Icon: XIcon, tone: styles.danger, label: 'Some checks were not successful' },
  pending: { Icon: DotFillIcon, tone: styles.attention, label: "Some checks haven't completed yet" },
  expected: { Icon: DotFillIcon, tone: styles.attention, label: "Some checks haven't completed yet" },
};

/** The overall check result of one commit, drawn as GitHub's timeline does. It only reports a result: it is not a link and opens nothing. Draws nothing for a commit with no checks. */
export function CommitCheckMark({ state }: { state: CheckRollupState | null }) {
  const mark = state === null ? undefined : MARKS[state];
  if (mark === undefined) {
    return null;
  }
  return <mark.Icon size={16} aria-label={mark.label} className={mark.tone} />;
}
