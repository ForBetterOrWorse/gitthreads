import type { ShortcutAction } from '../keyboard/shortcut-actions';
import { keyForAction } from '../keyboard/shortcut-keys';
import { usePreferencesStore } from '../store/preferences-store';

/** The key to show for an action. Null while single-key shortcuts are off or the action has no key. */
export function useShortcutKey(action: ShortcutAction): string | null {
  const shortcutsOn = usePreferencesStore((state) => state.singleKeyShortcuts);
  const key = usePreferencesStore((state) => keyForAction(action, state.shortcutKeys));
  return shortcutsOn ? key : null;
}
