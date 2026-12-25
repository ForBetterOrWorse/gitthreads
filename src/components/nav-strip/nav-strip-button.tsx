import { IconButton, type IconButtonProps } from '@primer/react';
import type { ElementType } from 'react';
import styles from './nav-strip.module.css';
import { countName, type CountNoun } from './count-name';

export type NavStripButtonProps = Omit<IconButtonProps, 'icon' | 'aria-label' | 'aria-labelledby'> & {
  label: string;
  /** The count of the button's lists. A dot shows while above zero. */
  count: number;
  countNoun?: CountNoun;
  /** A component declared outside render. A new one on each render would replace the drawn icon each time. */
  icon: ElementType;
  /** Whether the open list is this button's. */
  current: boolean;
};

/** An icon-only button for a `NavToolbar`, with its name in a tooltip. Any other prop reaches the button, so it can anchor a menu. */
export function NavStripButton({ label, count, countNoun, icon, current, ...props }: NavStripButtonProps) {
  return (
    <IconButton
      {...props}
      icon={icon}
      aria-label={countName(label, count, countNoun)}
      aria-current={current ? 'page' : undefined}
      variant="invisible"
      tooltipDirection="e"
      notificationIndicator={count > 0 ? 'icon' : undefined}
      className={styles.button}
    />
  );
}
