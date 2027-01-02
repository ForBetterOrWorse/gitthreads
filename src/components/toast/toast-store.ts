import { create } from 'zustand';
import { announce } from '../live-region/announce';
import type { ToastVariant } from './toast';

type Message = {
  text: string;
  variant: ToastVariant;
  /** Tells two messages with the same text apart, so the second one restarts the toast's timer. */
  id: number;
};

export const useToastStore = create<{ message: Message | null }>()(() => ({ message: null }));

let nextId = 0;

/** Shows a short message in a toast and announces it, for a key press or menu item whose result no control shows. It replaces the message before it. */
export function showToast(text: string, variant: ToastVariant): void {
  nextId += 1;
  announce(text);
  useToastStore.setState({ message: { text, variant, id: nextId } });
}

/** Shows how a link copy went. */
export function reportLinkCopy(copy: Promise<void>): void {
  copy.then(
    () => showToast('Link copied', 'success'),
    () => showToast("Couldn't copy the link.", 'error')
  );
}
