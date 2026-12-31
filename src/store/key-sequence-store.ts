import { create } from 'zustand';

type KeySequenceState = {
  /** True after `g` while the app waits for the second key of a shortcut. */
  waitingForSecondKey: boolean;
  start: () => void;
  cancel: () => void;
};

export const useKeySequenceStore = create<KeySequenceState>()((set) => ({
  waitingForSecondKey: false,
  start: () => set({ waitingForSecondKey: true }),
  cancel: () => set({ waitingForSecondKey: false }),
}));
