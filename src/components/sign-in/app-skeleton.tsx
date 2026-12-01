import styles from './app-skeleton.module.css';

const NAV_SECTION_SIZES = [3, 3, 2];
const LIST_ROWS = 16;
/** A comment card holds this many text lines; an event is a one-line entry such as "carol-eng reviewed". */
const TIMELINE: Array<number | 'event'> = [4, 2, 'event', 3];

function lines(count: number) {
  return Array.from({ length: count }, (_, index) => <div key={index} className={styles.line} />);
}

function NavItem() {
  return (
    <div className={styles.navItem}>
      <div className={styles.dot} />
      <div className={styles.label} />
      <div className={styles.badge} />
    </div>
  );
}

type AppSkeletonProps = {
  /** Fades the outline out while it stays mounted, so showing and hiding it animates both ways. */
  visible: boolean;
};

/** A faint outline of the app's three panes, drawn behind the sign-in screen as decoration. */
export function AppSkeleton({ visible }: AppSkeletonProps) {
  return (
    <div aria-hidden="true" className={visible ? styles.skeleton : `${styles.skeleton} ${styles.hidden}`}>
      <div className={styles.nav}>
        <div className={styles.inbox}>
          <NavItem />
        </div>
        {NAV_SECTION_SIZES.map((size, sectionIndex) => (
          <div key={sectionIndex} className={styles.section}>
            <div className={styles.heading} />
            {Array.from({ length: size }, (_, index) => (
              <NavItem key={index} />
            ))}
          </div>
        ))}
      </div>
      <div className={styles.list}>
        {Array.from({ length: LIST_ROWS }, (_, index) => (
          <div key={index} className={styles.row}>
            {lines(2)}
          </div>
        ))}
      </div>
      <div className={styles.conversation}>
        <div className={styles.title} />
        <div className={styles.timeline}>
          {TIMELINE.map((entry, index) =>
            entry === 'event' ? (
              <div key={index} className={styles.event}>
                <div className={styles.eventIcon} />
                <div className={styles.eventActor} />
                <div className={styles.eventText} />
              </div>
            ) : (
              <div key={index} className={styles.card}>
                {lines(entry)}
              </div>
            )
          )}
        </div>
      </div>
    </div>
  );
}
