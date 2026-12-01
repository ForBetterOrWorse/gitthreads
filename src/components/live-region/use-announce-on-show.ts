import { useEffect, useRef } from 'react';
import { announce } from './announce';

type AnnounceOnShowOptions = {
  /** Tells one showing from the next. Without it, a changed message counts as a new showing. */
  key?: unknown;
  /** Announced when the message goes away, such as "Back online." when an offline banner leaves. */
  exit?: string;
  /** Leaves the first message the hook sees unannounced, such as the status found at launch. */
  skipInitial?: boolean;
};

type Shown = { message: string | null; identity: unknown; exit: string | undefined };

/**
 * Announces the text a banner or inline message shows, from the same string, when it appears.
 * Pass `undefined` while the state is unknown, `null` when nothing shows.
 */
export function useAnnounceOnShow(message: string | null | undefined, { key, exit, skipInitial = false }: AnnounceOnShowOptions = {}): void {
  const shown = useRef<Shown | null>(null);

  useEffect(() => {
    if (message === undefined) {
      return;
    }
    const before = shown.current;
    const identity = key === undefined ? message : key;
    shown.current = { message, identity, exit };
    if (before === null && skipInitial) {
      return;
    }
    if (message !== null) {
      if (before === null || before.message === null || before.identity !== identity) {
        announce(message);
      }
    } else if (before?.message != null && before.exit) {
      announce(before.exit);
    }
  }, [message, key, exit, skipInitial]);
}
