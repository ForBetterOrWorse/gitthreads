import type { ReactNode } from 'react';
import { MissingContent } from '../feedback/missing-content';
import styles from './empty-list.module.css';

type EmptyListProps = Pick<Parameters<typeof MissingContent>[0], 'description' | 'icon' | 'action'> & { heading: string; tip?: ReactNode };

/** Goes beside the list's scroll area: inside it, the scrolled content's own layer would keep this below the toolbar. A way out of an empty list is never the action the view exists for, so it uses the default variant. */
export function EmptyList({ heading, tip, ...content }: EmptyListProps) {
  return (
    <div className={styles.empty}>
      <MissingContent headingLevel="h3" title={heading} {...content} />
      {tip === undefined ? null : <div className={styles.tip}>{tip}</div>}
    </div>
  );
}
