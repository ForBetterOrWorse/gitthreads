import { VisuallyHidden } from '@primer/react';
import styles from './update-dot.module.css';

type UpdateDotProps = {
  label?: string;
};

/** The dot that marks a control with an update, with the text screen readers read in its place. */
export function UpdateDot({ label = 'New version ready' }: UpdateDotProps) {
  return (
    <>
      <span aria-hidden="true" className={styles.dot} /> <VisuallyHidden>{label}</VisuallyHidden>
    </>
  );
}
