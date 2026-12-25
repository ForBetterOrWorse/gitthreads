import type { ReactNode } from 'react';
import styles from './inline-code.module.css';

/** A value set apart from the sentence around it, such as a commit id or a token scope. Branch names use Primer's `BranchName`. */
export function InlineCode({ children }: { children: ReactNode }) {
  return <code className={styles.code}>{children}</code>;
}
