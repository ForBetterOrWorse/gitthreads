import { create } from 'zustand';

type TipsState = {
  /** The conversation pane can't see what the thread list shows, so an empty list reports itself here and takes the tip. */
  listEmpty: boolean;
  setListEmpty: (listEmpty: boolean) => void;
};

export const useTipsStore = create<TipsState>()((set) => ({
  listEmpty: false,
  setListEmpty: (listEmpty) => set({ listEmpty }),
}));
