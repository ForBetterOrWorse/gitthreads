import { useLayoutEffect, type RefObject } from 'react';
import { create } from 'zustand';

/** What a page that replaces another still has to put in place before it can be shown. All clear on any other page. */
type RestoreState = {
  /** The data behind the restored view is still being read. */
  loading: boolean;
  /** The scroll offset still to apply to the list, else `null`. */
  list: number | null;
  /** The scroll offset still to apply to the open thread or post, else `null`. It also stays until that content is in place. */
  content: number | null;
};

export const useRestoreStore = create<RestoreState>()(() => ({ loading: false, list: null, content: null }));

export function isRestoring({ loading, list, content }: RestoreState): boolean {
  return loading || list !== null || content !== null;
}

/** Scrolls the open thread or post to its restored offset, once `ready` says its content is in the page. */
export function useRestoredContentScroll(ready: boolean, ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const offset = useRestoreStore.getState().content;
    if (ready && offset !== null) {
      ref.current!.scrollTop = offset;
      useRestoreStore.setState({ content: null });
    }
  }, [ready, ref]);
}
