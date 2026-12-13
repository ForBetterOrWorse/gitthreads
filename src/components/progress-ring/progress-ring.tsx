import styles from './progress-ring.module.css';

type ProgressRingProps = {
  /** How much is done, from 0 to 100. */
  percent: number;
};

/** A small circle that fills clockwise from the top as `percent` grows. It sits where a count badge would, and the control that holds it states the value in its own accessible name. */
export function ProgressRing({ percent }: ProgressRingProps) {
  return (
    <svg className={styles.ring} viewBox="0 0 20 20" aria-hidden="true" focusable="false">
      <circle className={styles.track} cx="10" cy="10" r="9.5" />
      {/* A stroke as wide as the radius, with `pathLength` of 100, draws a pie slice whose dash length is the percentage. */}
      <circle className={styles.fill} cx="10" cy="10" r="4.75" pathLength="100" strokeDasharray={`${percent} 100`} />
    </svg>
  );
}
