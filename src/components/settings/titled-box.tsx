import { Stack } from '@primer/react';
import type { ReactNode } from 'react';
import { Title } from '../title';
import styles from './titled-box.module.css';

type TitledBoxProps = {
  title: string;
  /** The heading's id, for naming the content after it. */
  titleId: string;
  /** A control at the end of the header row. */
  action?: ReactNode;
  children: ReactNode;
};

/** A bordered box with its title in a header row, as on GitHub's ruleset pages. */
export function TitledBox({ title, titleId, action, children }: TitledBoxProps) {
  return (
    <div className={styles.box}>
      <div className={styles.header}>
        <Stack direction="horizontal" align="center" justify="space-between" gap="normal" padding="condensed" wrap="wrap">
          <Title level="box" as="h3" id={titleId}>
            {title}
          </Title>
          {action}
        </Stack>
      </div>
      {children}
    </div>
  );
}
