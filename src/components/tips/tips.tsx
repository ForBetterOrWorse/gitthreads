import { KeybindingHint } from '@primer/react/experimental';
import type { ReactNode } from 'react';
import type { ShortcutAction } from '../../keyboard/shortcut-actions';
import { keyForAction, type ShortcutKeys } from '../../keyboard/shortcut-keys';
import { useViewStore, type SettingsSection } from '../../store/view-store';
import { Link } from '../link';
import { ShortcutKeyHint } from '../shortcut-key-hint';

const DAY_MS = 86_400_000;

export type TipConditions = {
  shortcutsOn: boolean;
  shortcutKeys: ShortcutKeys;
  sidebarOpen: boolean;
  doneListOff: boolean;
  /** A rule that is Off counts as a rule, because its user already knows the feature. */
  noAutoDoneRules: boolean;
};

export type TipPane = 'list' | 'conversation';

type Tip = {
  id: string;
  /** Where the tip shows: beside what it is about. */
  pane: TipPane;
  /** The actions whose keys the tip names. It applies only while shortcuts are on and each has a key. */
  actions?: readonly ShortcutAction[];
  /** Absent for a tip that always applies. */
  appliesWhen?: (conditions: TipConditions) => boolean;
  content: ReactNode;
};

function SettingsLink({ section, children }: { section: SettingsSection; children: string }) {
  return (
    <Link variant="inline" as="button" type="button" onClick={() => useViewStore.getState().openSettings(section)}>
      {children}
    </Link>
  );
}

const DAILY_TIPS: readonly Tip[] = [
  {
    id: 'command-palette',
    pane: 'conversation',
    actions: ['commandPalette'],
    content: (
      <>
        You can press <ShortcutKeyHint action="commandPalette" /> to open the command palette and search all your threads.
      </>
    ),
  },
  { id: 'reminder', pane: 'list', content: 'The clock icon on a thread lets you set a reminder for later.' },
  {
    id: 'collapse-sidebar',
    pane: 'conversation',
    actions: ['toggleSidebar'],
    appliesWhen: ({ sidebarOpen }) => sidebarOpen,
    content: (
      <>
        You can tuck the sidebar away with <ShortcutKeyHint action="toggleSidebar" />.
      </>
    ),
  },
  {
    id: 'auto-done',
    pane: 'conversation',
    appliesWhen: ({ noAutoDoneRules }) => noAutoDoneRules,
    content: (
      <>
        Auto-done can clear merged pull requests for you. Add a rule in <SettingsLink section="auto-done">Auto-done settings</SettingsLink>.
      </>
    ),
  },
  {
    id: 'all-shortcuts',
    pane: 'conversation',
    actions: ['showShortcuts'],
    content: (
      <>
        You can press <ShortcutKeyHint action="showShortcuts" /> anytime to see all the keyboard shortcuts.
      </>
    ),
  },
  {
    id: 'select-range',
    pane: 'list',
    content: (
      <>
        To select several threads in a row, check the first one, then hold <KeybindingHint keys="Shift" /> and check the last one.
      </>
    ),
  },
  {
    id: 'arrow-keys',
    pane: 'list',
    content: (
      <>
        You can use the <KeybindingHint keys="ArrowUp" /> and <KeybindingHint keys="ArrowDown" /> keys to move through the list.
      </>
    ),
  },
  {
    id: 'pane-keys',
    pane: 'conversation',
    actions: ['firstPane', 'secondPane', 'thirdPane'],
    content: (
      <>
        <ShortcutKeyHint action="firstPane" />, <ShortcutKeyHint action="secondPane" />, and <ShortcutKeyHint action="thirdPane" /> take you straight to each pane.
      </>
    ),
  },
  {
    id: 'done-list',
    pane: 'conversation',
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
    pane: 'conversation',
    content: (
      <>
        When you&apos;re finished with a thread, <KeybindingHint keys="Escape" /> closes it.
      </>
    ),
  },
  {
    id: 'clear-selection',
    pane: 'list',
    content: (
      <>
        With threads selected, you can use <KeybindingHint keys="Escape" /> to clear the selection.
      </>
    ),
  },
  {
    id: 'row-actions',
    pane: 'list',
    content: (
      <>
        From a thread in the list, you can use the <KeybindingHint keys="ArrowLeft" /> and <KeybindingHint keys="ArrowRight" /> keys to reach its actions.
      </>
    ),
  },
  {
    id: 'desktop-alerts',
    pane: 'conversation',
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
  const tips = DAILY_TIPS.filter(({ actions, appliesWhen }) => {
    const keysShown = actions === undefined || (conditions.shortcutsOn && actions.every((action) => keyForAction(action, conditions.shortcutKeys) !== null));
    return keysShown && (appliesWhen === undefined || appliesWhen(conditions));
  });
  return tips[dayNumber(day) % tips.length];
}
