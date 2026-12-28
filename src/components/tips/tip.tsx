import { LightBulbIcon } from '@primer/octicons-react';
import { Stack, VisuallyHidden } from '@primer/react';
import type { ReactNode } from 'react';
import styles from './tip.module.css';

type TipProps = {
  children: ReactNode;
};

/** A quiet hint about the app. The caller decides where it goes. */
export function Tip({ children }: TipProps) {
  return (
    <Stack direction="horizontal" justify="center" gap="condensed" className={styles.tip}>
      <span className={styles.icon}>
        <LightBulbIcon />
      </span>
      <p className={styles.text}>
        <VisuallyHidden>Tip:</VisuallyHidden> {children}
      </p>
    </Stack>
  );
}
