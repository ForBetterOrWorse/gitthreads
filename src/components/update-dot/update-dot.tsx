import { VisuallyHidden } from '@primer/react';
import styles from './update-dot.module.css';

/** The dot that marks a control while a new version is ready, with the text screen readers read in its place. */
export function UpdateDot() {
  return (
    <>
      <span aria-hidden="true" className={styles.dot} /> <VisuallyHidden>New version ready</VisuallyHidden>
    </>
  );
}
