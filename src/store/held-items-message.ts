import { getAccessibleKeybindingHintString } from '@primer/react/experimental';
import { platform } from '@tauri-apps/plugin-os';
import { keyForAction } from '../keyboard/shortcut-keys';
import { usePreferencesStore } from './preferences-store';

/** What to announce when new items are held back: `subject`, then how to load them. */
export function heldItemsMessage(subject: string): string {
  const { singleKeyShortcuts, shortcutKeys } = usePreferencesStore.getState();
  const key = singleKeyShortcuts ? keyForAction('loadNew', shortcutKeys) : null;
  if (key === null) {
    return `${subject}. Go to Account and updates to load them.`;
  }
  const os = platform();
  return `${subject}. Press ${getAccessibleKeybindingHintString(key, os === 'macos' ? 'apple' : os === 'windows' ? 'windows' : 'other')} to load them.`;
}
