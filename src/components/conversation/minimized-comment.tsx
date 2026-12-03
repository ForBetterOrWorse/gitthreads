import { FoldIcon, UnfoldIcon } from '@primer/octicons-react';
import { Button, Stack } from '@primer/react';
import { type ReactNode, useState } from 'react';
import type { Minimized } from '../../ipc/bindings/Minimized';
import styles from './minimized-comment.module.css';

/** How GitHub words each reason it documents, after "marked as". Any other reason shows as GitHub's string with hyphens read as spaces. */
const REASON_PHRASES: Record<string, string> = {
  abuse: 'abuse',
  'off-topic': 'off-topic',
  outdated: 'outdated',
  resolved: 'resolved',
  duplicate: 'duplicate',
  spam: 'spam',
  'low-quality': 'low quality',
};

export function minimizedLine(minimized: Minimized): string {
  if (minimized.reason === null) {
    return 'This comment has been minimized.';
  }
  return `This comment was marked as ${REASON_PHRASES[minimized.reason] ?? minimized.reason.replace(/-/g, ' ')}.`;
}

type MinimizedCommentProps = {
  minimized: Minimized | null;
  /** True inside a review thread, where the avatar column already supplies the padding. */
  inThread?: boolean;
  /** The comment body. It stays out of the page until the reader asks for it. */
  children: ReactNode;
};

/** A comment a maintainer minimized on GitHub shows GitHub's line and a control in place of its body, as github.com does. Any other comment shows its body. */
export function MinimizedComment({ minimized, inThread = false, children }: MinimizedCommentProps) {
  const [shown, setShown] = useState(false);
  if (minimized === null) {
    return children;
  }
  return (
    <>
      <Stack direction="horizontal" wrap="wrap" align="center" justify="space-between" gap="condensed" padding={inThread ? 'none' : 'normal'}>
        <span className={styles.line}>{minimizedLine(minimized)}</span>
        <Button variant="invisible" size="small" leadingVisual={shown ? FoldIcon : UnfoldIcon} onClick={() => setShown(!shown)}>
          {shown ? 'Hide comment' : 'Show comment'}
        </Button>
      </Stack>
      {shown && children}
    </>
  );
}
