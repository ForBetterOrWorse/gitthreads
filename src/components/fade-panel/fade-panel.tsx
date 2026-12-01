import { useEffect, useState, type ReactNode } from 'react';
import styles from './fade-panel.module.css';

/** Matches the transition length in `fade-panel.module.css`. */
const FADE_MS = 150;

/** Stacks its panels in one grid cell, so a panel fading out and one fading in overlap instead of shifting the layout. */
export function FadeStack({ children }: { children: ReactNode }) {
  return <div className={styles.stack}>{children}</div>;
}

type FadePanelProps = {
  active: boolean;
  /** Drops the children once the fade-out ends, so the next time the panel shows they mount fresh. Otherwise the children stay mounted, hidden. */
  unmountWhenHidden?: boolean;
  children: ReactNode;
};

/** Fades in when it becomes active and out when it stops. A hidden panel is inert and out of the accessibility tree. */
export function FadePanel({ active, unmountWhenHidden = false, children }: FadePanelProps) {
  const [mounted, setMounted] = useState(active);
  if (active && !mounted) {
    setMounted(true);
  }

  useEffect(() => {
    if (active || !unmountWhenHidden) {
      return undefined;
    }
    const timer = setTimeout(() => setMounted(false), FADE_MS);
    return () => clearTimeout(timer);
  }, [active, unmountWhenHidden]);

  if (unmountWhenHidden && !mounted) {
    return null;
  }
  return (
    <div className={styles.panel} data-active={active} inert={!active} aria-hidden={!active}>
      {children}
    </div>
  );
}
