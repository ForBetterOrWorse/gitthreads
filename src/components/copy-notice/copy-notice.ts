import { create } from 'zustand';
import { announce } from '../live-region/announce';

type CopyNotice = {
  message: string;
  /** Tells two copies with the same message apart, so the second one restarts the pill's timer. */
  id: number;
};

export const useCopyNoticeStore = create<{ notice: CopyNotice | null }>()(() => ({ notice: null }));

let nextId = 0;

function show(message: string): void {
  nextId += 1;
  announce(message);
  useCopyNoticeStore.setState({ notice: { message, id: nextId } });
}

/** Shows and announces how a link copy went. A menu item closes and a key press has no control, so the pill is the only place the result can show. */
export function reportLinkCopy(copy: Promise<void>): void {
  copy.then(
    () => show('Link copied'),
    () => show("Couldn't copy the link.")
  );
}
