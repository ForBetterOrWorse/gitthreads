import { Dialog } from '@primer/react';
import { useCallback, useRef } from 'react';
import type { Thread } from '../../ipc/bindings/Thread';
import { useViewStore } from '../../store/view-store';
import { ScrollContent } from '../scroll-content/scroll-content';
import styles from './details-drawer.module.css';
import { ThreadDetails, type ThreadDetailsProps } from './thread-details';

/** Only issues and pull requests have details. */
export function hasDetails({ subjectType }: Thread): boolean {
  return subjectType === 'Issue' || subjectType === 'PullRequest';
}

type DetailsDrawerProps = Omit<ThreadDetailsProps, 'onRetry'>;

/** The open thread's details, in a dialog at the end edge of the window. */
export function DetailsDrawer(props: DetailsDrawerProps) {
  const open = useViewStore((state) => state.detailsOpen);
  return open ? <DetailsDialog {...props} /> : null;
}

function DetailsDialog({ thread, ...details }: DetailsDrawerProps) {
  const opener = useViewStore((state) => state.detailsOpener);
  const returnFocusRef = useRef(opener);
  const bodyRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => useViewStore.getState().closeDetails(), []);

  return (
    // 23rem for the text, which fits most linked titles.
    <Dialog title="Details" position="right" width="25rem" className={styles.drawer} returnFocusRef={returnFocusRef} onClose={close}>
      <Dialog.Body ref={bodyRef} tabIndex={-1}>
        <ScrollContent contentKey={thread.rowKey}>
          <ThreadDetails {...details} thread={thread} onRetry={() => bodyRef.current!.focus()} />
        </ScrollContent>
      </Dialog.Body>
    </Dialog>
  );
}
