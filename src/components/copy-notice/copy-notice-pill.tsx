import { useEffect } from 'react';
import { useCopyNoticeStore } from './copy-notice';
import styles from './copy-notice-pill.module.css';

const SHOW_MS = 2000;

/** Shows the result of the last link copy for a moment. Screen readers hear it through the live region. */
export function CopyNoticePill() {
  const notice = useCopyNoticeStore((state) => state.notice);

  useEffect(() => {
    if (notice === null) {
      return undefined;
    }
    const timer = setTimeout(() => useCopyNoticeStore.setState({ notice: null }), SHOW_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  if (notice === null) {
    return null;
  }
  return (
    <div className={styles.pill} aria-hidden="true">
      {notice.message}
    </div>
  );
}
