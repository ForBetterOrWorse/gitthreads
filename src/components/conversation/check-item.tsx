import { MarkGithubIcon } from '@primer/octicons-react';
import type { Icon } from '@primer/octicons-react';
import { Stack } from '@primer/react';
import type { ReactNode } from 'react';
import { ExternalLink } from './external-link';
import styles from './check-item.module.css';

export type Tone = 'success' | 'danger' | 'muted' | 'attention';

const TONE_CLASS: Record<Tone, string> = { success: styles.success, danger: styles.danger, muted: styles.muted, attention: styles.attention };

type CheckItemProps = {
  /** The status icon. `null` for a check with no outcome yet. */
  icon: { Icon: Icon; tone: Tone } | null;
  /** Names the icon for screen readers. Leave it out when `result` already says the same in words. */
  iconLabel?: string;
  /** Shows the GitHub mark that GitHub puts beside a check that comes from a workflow. */
  fromWorkflow?: boolean;
  title: ReactNode;
  /** The link target for `title`. Without it the title is plain text. */
  url: string | null;
  /** The outcome in words, shown beside the title. */
  result: string | null;
  /** Extra lines below the title and result. */
  detail?: ReactNode;
  /** Pinned to the end of the row. */
  trailing?: ReactNode;
};

/** One check in a list, laid out like GitHub's check rows: status icon, optional GitHub mark, title with its result beside it, then an optional trailing label. Dividers between rows come from the list that holds them. */
export function CheckItem({ icon, iconLabel, fromWorkflow = false, title, url, result, detail, trailing }: CheckItemProps) {
  return (
    <li className={styles.row}>
      <Stack direction="horizontal" align="start" gap="condensed">
        <span className={styles.lead}>
          {icon !== null && <icon.Icon size={16} aria-label={iconLabel} aria-hidden={iconLabel === undefined ? 'true' : undefined} className={TONE_CLASS[icon.tone]} />}
          {fromWorkflow && (
            <span className={styles.app} aria-hidden="true">
              <MarkGithubIcon size={16} />
            </span>
          )}
        </span>
        <span className={styles.main}>
          {url === null ? (
            <span className={styles.title}>{title}</span>
          ) : (
            <ExternalLink url={url} className={`${styles.title} ${styles.link}`}>
              {title}
            </ExternalLink>
          )}
          {result !== null && <span className={styles.result}>{result}</span>}
          {detail}
        </span>
        {trailing}
      </Stack>
    </li>
  );
}
