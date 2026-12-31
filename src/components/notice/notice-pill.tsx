import { useEffect } from 'react';
import { useNoticeStore } from './notice';
import styles from './notice-pill.module.css';

const SHOW_MS = 2000;

/** Shows the last notice for a moment, above any open dialog. Screen readers hear it through the live region. */
export function NoticePill() {
  const notice = useNoticeStore((state) => state.notice);

  useEffect(() => {
    if (notice === null) {
      return undefined;
    }
    const timer = setTimeout(() => useNoticeStore.setState({ notice: null }), SHOW_MS);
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
