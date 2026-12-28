import { create } from 'zustand';

type TipsState = {
  /** The conversation pane can't see what the thread list shows, so the failed search's tip reports itself here and the daily tip makes way for it. */
  searchTipShown: boolean;
  setSearchTipShown: (searchTipShown: boolean) => void;
};

export const useTipsStore = create<TipsState>()((set) => ({
  searchTipShown: false,
  setSearchTipShown: (searchTipShown) => set({ searchTipShown }),
}));
