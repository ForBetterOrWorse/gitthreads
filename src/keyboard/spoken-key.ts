import { getAccessibleKeybindingHintString } from '@primer/react/experimental';
import { platform } from '@tauri-apps/plugin-os';

/** A key string in words, such as "g then e", for text that is read aloud. */
export function spokenKey(key: string): string {
  const os = platform();
  return getAccessibleKeybindingHintString(key, os === 'macos' ? 'apple' : os === 'windows' ? 'windows' : 'other');
}
