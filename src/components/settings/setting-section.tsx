import { Stack } from '@primer/react';
import type { ReactNode } from 'react';
import styles from './setting-section.module.css';

/** A titled section below other content on a Settings page. The caller renders the title first. */
export function SettingSection({ children }: { children: ReactNode }) {
  return (
    <Stack gap="condensed" className={styles.section}>
      {children}
    </Stack>
  );
}
