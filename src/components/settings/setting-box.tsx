import type { ReactNode } from 'react';
import styles from './setting-box.module.css';

type SettingBoxProps = {
  /**
   * How a list inside another row sits: `indented` puts its rows under the parent's label, and
   * `blocks` keeps them level with the parent. Without it, the list is the outer bordered box.
   */
  nesting?: 'indented' | 'blocks';
  /** Marks an outer box whose settings can't be undone. */
  danger?: boolean;
  /** `SettingRow`s, or rows built on it. */
  children: ReactNode;
};

/** A group of related settings, with a divider between rows. */
export function SettingBox({ nesting, danger = false, children }: SettingBoxProps) {
  return <ul className={nesting ? styles[nesting] : danger ? `${styles.box} ${styles.danger}` : styles.box}>{children}</ul>;
}
