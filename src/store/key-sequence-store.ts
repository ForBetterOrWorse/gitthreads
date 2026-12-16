import { create } from 'zustand';

type KeySequenceState = {
  /** True after `g` while the app waits for the key that picks a screen. */
  waitingForScreenKey: boolean;
  start: () => void;
  cancel: () => void;
};

export const useKeySequenceStore = create<KeySequenceState>()((set) => ({
  waitingForScreenKey: false,
  start: () => set({ waitingForScreenKey: true }),
  cancel: () => set({ waitingForScreenKey: false }),
}));
