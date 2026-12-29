import { useEffect, useRef, type ReactNode } from 'react';
import { recordHeightCrossing } from '../../ipc/commands';
import styles from './scroll-content.module.css';

/** The height in CSS pixels where WebKit switches between its two ways of drawing scrolling content. */
const DRAWING_LIMIT = 2048;

type ScrollContentProps = {
  /** Names what the area shows. Replacing it with something else is not a height change, so nothing is counted then. `null` while there is nothing to count, such as a loading placeholder. */
  contentKey?: string | null;
  children: ReactNode;
};

/**
 * Wraps everything inside a scroll area whose content can change height while it is on screen, so WebKit doesn't keep
 * old drawings of it (see the stylesheet). It also counts the changes that would have left one, for the diagnostic log.
 */
export function ScrollContent({ contentKey = '', children }: ScrollContentProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (contentKey === null) {
      return;
    }
    let wasTall: boolean | null = null;
    const observer = new ResizeObserver(([entry]) => {
      const isTall = entry.contentRect.height > DRAWING_LIMIT;
      if (wasTall !== null && isTall !== wasTall) {
        void recordHeightCrossing();
      }
      wasTall = isTall;
    });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, [contentKey]);

  return (
    <div ref={ref} className={styles.content}>
      {children}
    </div>
  );
}
