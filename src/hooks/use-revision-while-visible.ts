import { useRef } from 'react';
import { useWindowVisibilityStore } from '../store/window-visibility-store';

/**
 * The revision to fetch for. It follows `revision`, except while the window is hidden: then it stays at the last one, so
 * one fetch applies the newest when the window shows again. A new key is never held.
 */
export function useRevisionWhileVisible(key: string | null, revision: string | null): string | null {
  const hidden = useWindowVisibilityStore((state) => state.hidden);
  const applied = useRef({ key, revision });
  if (applied.current.key !== key || !hidden) {
    applied.current = { key, revision };
  }
  return applied.current.revision;
}
