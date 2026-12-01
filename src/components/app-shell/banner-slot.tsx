import { useState, type AnimationEvent, type ReactNode } from 'react';
import styles from './banner-slot.module.css';

type BannerSlotProps = {
  /** `null` while nothing should show. The last content stays mounted until the exit animation ends. */
  children: ReactNode;
  /** Extra class for the outer element, for a slot that must fill its row. */
  className?: string;
};

export function BannerSlot({ children, className }: BannerSlotProps) {
  const [displayed, setDisplayed] = useState<ReactNode>(children);
  if (children !== null && displayed !== children) {
    setDisplayed(children);
  }
  const exiting = children === null && displayed !== null;

  function handleAnimationEnd(event: AnimationEvent<HTMLDivElement>) {
    if (exiting && event.target === event.currentTarget) {
      setDisplayed(null);
    }
  }

  if (displayed === null) {
    return null;
  }

  return (
    <div className={[exiting ? styles.exit : styles.enter, className].filter(Boolean).join(' ')} onAnimationEnd={handleAnimationEnd}>
      <div className={styles.content}>{displayed}</div>
    </div>
  );
}
