import { create } from 'zustand';

const LAST_RUN_VERSION_KEY = 'gitthreads:last-run-version';

/** Ways to say that reading the release notes is optional. Each one follows the See what's new button. */
const SKIP_LINES: readonly string[] = [
  "Or leave it wrapped. We won't be offended.",
  'Or carry on. The gift can wait.',
  'Or get back to your threads. They missed you.',
  'Or save it for a slow Friday.',
  'Or walk away. The gift respects your boundaries.',
  "Or don't. We had fun making it anyway.",
  'Or go close some issues. The gift believes in you.',
  "Or just admire the box. It's a nice box.",
  "Or check your inbox instead. The gift won't be jealous.",
  'Or ignore this. The update works either way.',
  'Or say no thanks. The gift can take it.',
  "Or leave the gift alone. It's enjoying the view.",
  'Or skip it. Most people do.',
  'Or carry on. You were doing fine without knowing.',
  "Or check your inbox. It's probably why you opened the app in the first place.",
  "Or read it later. It won't get more exciting.",
  "Or close some issues. That's more useful than reading this.",
];

type WhatsNewState = {
  /** The version the user updated to and the line shown with it. `null` when there is nothing to announce. */
  announcement: { version: string; skipLine: string } | null;
  /** Saves the running version, and announces it when the last launch ran another one. The first launch of an account announces nothing. */
  recordLaunch: (version: string) => void;
  dismiss: () => void;
};

/** Returns the version the last launch ran and saves this one. Without storage, no launch counts as an update. */
function swapLastRunVersion(version: string): string | null {
  try {
    const last = localStorage.getItem(LAST_RUN_VERSION_KEY);
    localStorage.setItem(LAST_RUN_VERSION_KEY, version);
    return last;
  } catch {
    return null;
  }
}

export const useWhatsNewStore = create<WhatsNewState>()((set) => ({
  announcement: null,
  recordLaunch: (version) => {
    const last = swapLastRunVersion(version);
    // A page can record the same launch twice, and the second time must keep the announcement.
    if (last !== null && last !== version) {
      set({ announcement: { version, skipLine: SKIP_LINES[Math.floor(Math.random() * SKIP_LINES.length)] } });
    }
  },
  dismiss: () => set({ announcement: null }),
}));
