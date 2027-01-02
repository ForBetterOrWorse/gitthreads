import { useEffect, useState } from 'react';
import { useStartOfToday } from '../../hooks/use-start-of-today';
import { getAutoDoneRules } from '../../ipc/commands';
import { isSidebarRowOn, usePreferencesStore } from '../../store/preferences-store';
import { useSidebarCollapseStore } from '../../store/sidebar-collapse-store';
import { useTipsStore } from '../../store/tips-store';
import { useViewStore } from '../../store/view-store';
import { Tip } from './tip';
import { dailyTip, type TipPane } from './tips';

/** Today's tip, picked from those that apply to how the app is set up, if it belongs in this pane. Hidden while a failed search shows its own tip, so there is one tip on screen at most. */
export function DailyTip({ pane }: { pane: TipPane }) {
  const today = useStartOfToday();
  const shortcutsOn = usePreferencesStore((state) => state.singleKeyShortcuts);
  const shortcutKeys = usePreferencesStore((state) => state.shortcutKeys);
  const doneListOff = usePreferencesStore((state) => !isSidebarRowOn(state.sidebarRows, 'group:done'));
  const sidebarOpen = useSidebarCollapseStore((state) => !state.collapsed);
  const inSettings = useViewStore((state) => state.screen === 'settings');
  const searchTipShown = useTipsStore((state) => state.searchTipShown);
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

  if (noAutoDoneRules === null || searchTipShown) {
    return null;
  }

  const tip = dailyTip(new Date(today), { shortcutsOn, shortcutKeys, sidebarOpen, doneListOff, noAutoDoneRules });
  return tip.pane === pane ? <Tip>{tip.content}</Tip> : null;
}
