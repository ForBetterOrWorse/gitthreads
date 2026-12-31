import { keyForAction } from '../keyboard/shortcut-keys';
import { spokenKey } from '../keyboard/spoken-key';
import { usePreferencesStore } from './preferences-store';

/** What to announce when new items are held back: `subject`, then how to load them. */
export function heldItemsMessage(subject: string): string {
  const { singleKeyShortcuts, shortcutKeys } = usePreferencesStore.getState();
  const key = singleKeyShortcuts ? keyForAction('loadNew', shortcutKeys) : null;
  if (key === null) {
    return `${subject}. Go to Account and updates to load them.`;
  }
  return `${subject}. Press ${spokenKey(key)} to load them.`;
}
