import { platform } from '@tauri-apps/plugin-os';
import { SHORTCUT_ACTIONS, type ShortcutAction } from './shortcut-actions';

const ACTIONS_BY_KEY: ReadonlyMap<string, ShortcutAction> = new Map((Object.keys(SHORTCUT_ACTIONS) as ShortcutAction[]).map((action) => [SHORTCUT_ACTIONS[action].defaultKey, action]));

/** Whether `Mod` (Cmd on macOS, Ctrl elsewhere) is held. Null when the press can't be a shortcut: Alt, the system's other modifier, or an IME composition. */
export function heldMod(event: KeyboardEvent): boolean | null {
  const isMac = platform() === 'macos';
  if (event.altKey || event.isComposing || (isMac ? event.ctrlKey : event.metaKey)) {
    return null;
  }
  return isMac ? event.metaKey : event.ctrlKey;
}

/** The press as a key string such as `e`, `Shift+E`, `Mod+Shift+C`, or `?`. Null when it can't be a shortcut, as with named keys like Enter. */
export function shortcutKey(event: KeyboardEvent): string | null {
  const mod = heldMod(event);
  if (mod === null || event.key.length !== 1) {
    return null;
  }
  const prefix = mod ? 'Mod+' : '';
  // Shift is already part of any other character, and which keys type it differs between layouts.
  if (!/\p{L}/u.test(event.key)) {
    return `${prefix}${event.key}`;
  }
  // Caps Lock changes the case of `event.key`, so only Shift decides it.
  const letter = mod || event.shiftKey ? event.key.toUpperCase() : event.key.toLowerCase();
  return `${prefix}${event.shiftKey ? 'Shift+' : ''}${letter}`;
}

/** Whether the key is held with `Mod`, so it types nothing in a text field. */
export function hasMod(key: string): boolean {
  return key.startsWith('Mod+');
}

/** The action's key, whether or not single-key shortcuts are on. Null for an action with no key. */
export function keyForAction(action: ShortcutAction): string | null {
  return SHORTCUT_ACTIONS[action].defaultKey;
}

export function actionForKey(key: string): ShortcutAction | undefined {
  return ACTIONS_BY_KEY.get(key);
}
