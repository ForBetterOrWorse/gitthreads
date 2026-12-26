import { Text } from '@primer/react';
import type { ReactNode } from 'react';
import styles from './setting-row.module.css';

type SettingRowProps = {
  label: string;
  /** For the control's `aria-labelledby`. */
  labelId?: string;
  description?: ReactNode;
  /** For the control's `aria-describedby`. */
  descriptionId?: string;
  icon?: ReactNode;
  strong?: boolean;
  /** The switch, menu, or button at the right of the row. */
  control: ReactNode;
  /** An error or a result, shown under the description across the row. */
  message?: ReactNode;
  /** Rows nested under this one. */
  children?: ReactNode;
};

/** One setting in a `SettingBox`. */
export function SettingRow({ label, labelId, description, descriptionId, icon, strong = false, control, message, children }: SettingRowProps) {
  return (
    <li>
      <div className={styles.row}>
        {icon ? <span className={styles.icon}>{icon}</span> : null}
        <Text id={labelId} size="medium" weight={strong ? 'semibold' : 'normal'} className={styles.label}>
          {label}
        </Text>
        <div className={styles.control}>{control}</div>
        {description ? (
          <Text as="div" id={descriptionId} size="small" className={styles.description}>
            {description}
          </Text>
        ) : null}
        <div className={styles.message}>{message}</div>
      </div>
      {children}
    </li>
  );
}
