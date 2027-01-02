import type { ReactNode } from 'react';
import styles from './toast.module.css';

export type ToastVariant = 'info' | 'success' | 'error';

type ToastProps = {
  variant: ToastVariant;
  icon: ReactNode;
  children: ReactNode;
  /** A button that closes the toast. */
  action?: ReactNode;
  /** Lets clicks reach what the toast covers. */
  passThrough?: boolean;
};

/** GitHub's toast: a colored icon block and a message, floating over the bottom left corner, above any open dialog. */
export function Toast({ variant, icon, children, action, passThrough = false }: ToastProps) {
  return (
    <div className={passThrough ? `${styles.toast} ${styles.passThrough}` : styles.toast}>
      <span className={`${styles.icon} ${styles[variant]}`} aria-hidden="true">
        {icon}
      </span>
      <div className={styles.content}>{children}</div>
      {action === undefined ? null : <div className={styles.action}>{action}</div>}
    </div>
  );
}
