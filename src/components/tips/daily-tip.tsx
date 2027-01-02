import { useEffect, useState } from 'react';
import { useStartOfToday } from '../../hooks/use-start-of-today';
import { getAutoDoneRules } from '../../ipc/commands';
import { isSidebarRowOn, usePreferencesStore } from '../../store/preferences-store';
import { useSidebarCollapseStore } from '../../store/sidebar-collapse-store';
import { useViewStore } from '../../store/view-store';
import { Tip } from './tip';
import { dailyTip } from './tips';

/** Today's tip, picked from those that apply to how the app is set up. The caller renders it in one empty pane at most. */
export function DailyTip() {
  const today = useStartOfToday();
  const shortcutsOn = usePreferencesStore((state) => state.singleKeyShortcuts);
  const shortcutKeys = usePreferencesStore((state) => state.shortcutKeys);
  const doneListOff = usePreferencesStore((state) => !isSidebarRowOn(state.sidebarRows, 'group:done'));
  const sidebarOpen = useSidebarCollapseStore((state) => !state.collapsed);
  const inSettings = useViewStore((state) => state.screen === 'settings');
  const [noAutoDoneRules, setNoAutoDoneRules] = useState<boolean | null>(null);

  // The inbox stays mounted behind Settings, where rules change, so they are read again on the way out.
  useEffect(() => {
    if (inSettings) {
      return;
    }
    let stale = false;
    void getAutoDoneRules().then((rules) => {
      if (!stale) {
        setNoAutoDoneRules(rules.length === 0);
      }
    });
    return () => {
      stale = true;
    };
  }, [inSettings]);

  if (noAutoDoneRules === null) {
    return null;
  }

  const tip = dailyTip(new Date(today), { shortcutsOn, shortcutKeys, sidebarOpen, doneListOff, noAutoDoneRules });
  return <Tip>{tip.content}</Tip>;
}
