import { XIcon } from '@primer/octicons-react';
import { IconButton, Stack } from '@primer/react';
import { type ReactNode, type RefObject, useEffect, useId, useRef } from 'react';
import type { Thread } from '../../ipc/bindings/Thread';
import { useViewStore } from '../../store/view-store';
import { ScrollContent } from '../scroll-content/scroll-content';
import { Title } from '../title';
import styles from './details-drawer.module.css';

/** Only issues and pull requests have details. */
export function hasDetails({ subjectType }: Thread): boolean {
  return subjectType === 'Issue' || subjectType === 'PullRequest';
}

type DetailsDrawerProps = {
  /** Gets focus back when the drawer closes. */
  returnFocusRef: RefObject<HTMLButtonElement | null>;
  /** Names the thread whose details show. */
  contentKey: string;
  children?: ReactNode;
};

/**
 * The open thread's details, over the end of the conversation. It isn't modal, so the list and conversation stay usable, and it
 * has no dialog role, which would pause the app's shortcuts. Render it only for a thread that has details: it stays mounted while
 * closed to slide in and out.
 */
export function DetailsDrawer({ returnFocusRef, contentKey, children }: DetailsDrawerProps) {
  const open = useViewStore((state) => state.detailsOpen);
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Focus follows a change of `open`, not a drawer that mounts already open.
  const wasOpen = useRef(open);

  useEffect(() => {
    if (wasOpen.current === open) {
      return;
    }
    wasOpen.current = open;
    if (open) {
      // The drawer is still outside the pane as it starts to slide in, and scrolling to it would shift the pane.
      headingRef.current?.focus({ preventScroll: true });
    } else {
      returnFocusRef.current?.focus();
    }
  }, [open, returnFocusRef]);

  return (
    <Stack as="aside" gap="none" className={open ? styles.drawer : `${styles.drawer} ${styles.closed}`} aria-labelledby={headingId} inert={!open}>
      <Stack direction="horizontal" align="center" justify="space-between" gap="condensed" padding="condensed" className={styles.header}>
        <Title ref={headingRef} level="box" as="h3" id={headingId} tabIndex={-1} className={styles.title}>
          Details
        </Title>
        <IconButton icon={XIcon} aria-label="Close details" variant="invisible" size="small" onClick={() => useViewStore.getState().setDetailsOpen(false)} />
      </Stack>
      {/* eslint-disable-next-line jsx-a11y-x/no-noninteractive-tabindex -- a scrollable region must be focusable (WCAG 2.1.1). */}
      <div className={styles.scroller} role="group" aria-labelledby={headingId} tabIndex={0}>
        <ScrollContent contentKey={contentKey}>{children}</ScrollContent>
      </div>
    </Stack>
  );
}
