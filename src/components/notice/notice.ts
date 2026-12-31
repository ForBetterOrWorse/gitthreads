import { create } from 'zustand';
import { announce } from '../live-region/announce';

type Notice = {
  message: string;
  /** Tells two notices with the same message apart, so the second one restarts the pill's timer. */
  id: number;
};

export const useNoticeStore = create<{ notice: Notice | null }>()(() => ({ notice: null }));

let nextId = 0;

/** Shows a short message in the pill and announces it, for a key press or menu item whose result no control shows. It replaces the message before it. */
export function showNotice(message: string): void {
  nextId += 1;
  announce(message);
  useNoticeStore.setState({ notice: { message, id: nextId } });
}

/** Shows how a link copy went. */
export function reportLinkCopy(copy: Promise<void>): void {
  copy.then(
    () => showNotice('Link copied'),
    () => showNotice("Couldn't copy the link.")
  );
}
