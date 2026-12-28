import { KeybindingHint } from '@primer/react/experimental';
import type { ReactNode } from 'react';
import { useViewStore, type SettingsSection } from '../../store/view-store';
import { Link } from '../link';

const DAY_MS = 86_400_000;

export type TipConditions = {
  shortcutsOn: boolean;
  sidebarOpen: boolean;
  doneListOff: boolean;
  /** A rule that is Off counts as a rule, because its user already knows the feature. */
  noAutoDoneRules: boolean;
};

type Tip = {
  id: string;
  /** Absent for a tip that always applies. */
  appliesWhen?: (conditions: TipConditions) => boolean;
  content: ReactNode;
};

/** A key inside a tip's sentence. */
export function TipKey({ keys }: { keys: string }) {
  return <KeybindingHint keys={keys} format="full" size="small" />;
}

function SettingsLink({ section, children }: { section: SettingsSection; children: string }) {
  return (
    <Link underline as="button" type="button" onClick={() => useViewStore.getState().openSettings(section)}>
      {children}
    </Link>
  );
}

const DAILY_TIPS: readonly Tip[] = [
  {
    id: 'command-palette',
    appliesWhen: ({ shortcutsOn }) => shortcutsOn,
    content: (
      <>
        You can press <TipKey keys="Mod+K" /> to open the command palette and search all your threads.
      </>
    ),
  },
  { id: 'reminder', content: 'The clock icon on a thread lets you set a reminder for later.' },
  {
    id: 'collapse-sidebar',
    appliesWhen: ({ shortcutsOn, sidebarOpen }) => shortcutsOn && sidebarOpen,
    content: (
      <>
        You can tuck the sidebar away with <TipKey keys="Mod+Shift+S" />.
      </>
    ),
  },
  {
    id: 'auto-done',
    appliesWhen: ({ noAutoDoneRules }) => noAutoDoneRules,
    content: (
      <>
        Auto-done can clear merged pull requests for you. Add a rule in <SettingsLink section="auto-done">Auto-done settings</SettingsLink>.
      </>
    ),
  },
  {
    id: 'all-shortcuts',
    appliesWhen: ({ shortcutsOn }) => shortcutsOn,
    content: (
      <>
        You can press <TipKey keys="?" /> anytime to see all the keyboard shortcuts.
      </>
    ),
  },
  {
    id: 'select-range',
    content: (
      <>
        To select several threads in a row, check the first one, then hold <TipKey keys="Shift" /> and check the last one.
      </>
    ),
  },
  {
    id: 'pane-keys',
    appliesWhen: ({ shortcutsOn }) => shortcutsOn,
    content: (
      <>
        <TipKey keys="Mod+1" />, <TipKey keys="Mod+2" />, and <TipKey keys="Mod+3" /> take you straight to each pane.
      </>
    ),
  },
  {
    id: 'done-list',
    appliesWhen: ({ doneListOff }) => doneListOff,
    content: (
      <>
        You can see the threads you&apos;ve marked as done by turning on the Done list in <SettingsLink section="sidebar-done">Sidebar settings</SettingsLink>.
      </>
    ),
  },
  // Escape works with the keyboard shortcuts off, so this one always applies.
  {
    id: 'close-thread',
    content: (
      <>
        When you&apos;re finished with a thread, <TipKey keys="Escape" /> closes it.
      </>
    ),
  },
  {
    id: 'desktop-alerts',
    content: (
      <>
        You can pick which threads alert you in <SettingsLink section="alerts-priority">Desktop alerts settings</SettingsLink>.
      </>
    ),
  },
];

/** Counts calendar days, so a day that daylight saving time makes shorter or longer still counts as one. */
function dayNumber(day: Date): number {
  return Date.UTC(day.getFullYear(), day.getMonth(), day.getDate()) / DAY_MS;
}

/** The same local day and conditions always give the same tip, so nothing needs to be stored. */
export function dailyTip(day: Date, conditions: TipConditions): Tip {
  const tips = DAILY_TIPS.filter(({ appliesWhen }) => appliesWhen === undefined || appliesWhen(conditions));
  return tips[dayNumber(day) % tips.length];
}
