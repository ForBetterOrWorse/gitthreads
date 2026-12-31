import { VisuallyHidden } from '@primer/react';
import type { ReactNode } from 'react';
import type { DiffLine } from './diff-hunk';
import styles from './diff-view.module.css';

const DIFF_LINE_CLASS = { hunk: styles.diffHunk, added: styles.diffAdded, removed: styles.diffRemoved, context: styles.diffLine } as const;

function DiffLineText({ line }: { line: DiffLine }) {
  let cursor = line.marker.length;
  const parts: ReactNode[] = [];
  line.changed.forEach(([start, end]) => {
    parts.push(line.text.slice(cursor, start));
    parts.push(
      <span key={start} className={line.kind === 'added' ? styles.diffWordAdded : styles.diffWordRemoved}>
        {line.text.slice(start, end)}
      </span>
    );
    cursor = end;
  });
  parts.push(line.text.slice(cursor));
  return <>{parts}</>;
}

/** A diff's lines, with their numbers and the changed words marked. */
export function DiffView({ lines }: { lines: DiffLine[] }) {
  return (
    <pre className={styles.diff} role="region" aria-label="Diff">
      <code>
        {lines.map((line, index) => (
          <span key={index} className={DIFF_LINE_CLASS[line.kind]}>
            <span className={styles.diffGutter} data-diff-gutter>
              <span aria-hidden="true" className={styles.diffNumber}>
                {line.oldNumber}
              </span>
              <span aria-hidden="true" className={styles.diffNumber}>
                {line.newNumber}
              </span>
              {line.label && <VisuallyHidden>{line.label}, </VisuallyHidden>}
            </span>
            <span className={styles.diffMarker}>{line.marker}</span>
            <DiffLineText line={line} />
            {'\n'}
          </span>
        ))}
      </code>
    </pre>
  );
}
