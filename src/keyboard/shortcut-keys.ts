import { platform } from '@tauri-apps/plugin-os';
import { SHORTCUT_ACTIONS, type ShortcutAction } from './shortcut-actions';

/** Whether `Mod` (Cmd on macOS, Ctrl elsewhere) is held. Null when the press can't be a shortcut: Alt, the system's other modifier, or an IME composition. */
export function heldMod(event: KeyboardEvent): boolean | null {
  const isMac = platform() === 'macos';
  if (event.altKey || event.isComposing || (isMac ? event.ctrlKey : event.metaKey)) {
    return null;
  }
  return isMac ? event.metaKey : event.ctrlKey;
}

/** The press as a key string such as `e`, `Shift+E`, `Mod+Shift+C`, `?`, or `Plus`. Null when it can't be a shortcut, as with Space and named keys like Enter. */
export function shortcutKey(event: KeyboardEvent): string | null {
  const mod = heldMod(event);
  // Space presses buttons and scrolls.
  if (mod === null || event.key.length !== 1 || event.key === ' ') {
    return null;
  }
  const prefix = mod ? 'Mod+' : '';
  // Shift is already part of any other character, and which keys type it differs between layouts.
  if (!/\p{L}/u.test(event.key)) {
    // Primer's `KeybindingHint` splits a key string on `+`, and draws `Plus` as "+".
    return `${prefix}${event.key === '+' ? 'Plus' : event.key}`;
  }
  // Caps Lock changes the case of `event.key`, so only Shift decides it.
  const letter = mod || event.shiftKey ? event.key.toUpperCase() : event.key.toLowerCase();
  return `${prefix}${event.shiftKey ? 'Shift+' : ''}${letter}`;
}

/** Whether the key is held with `Mod`, so it types nothing in a text field. */
export function hasMod(key: string): boolean {
  return key.startsWith('Mod+');
}

/** A key or a chord. A symbol is the character typed, so only a letter is written with `Shift`. */
const CHORD = /^(Mod\+)?(Shift\+)?(Plus|[^\s+])$/u;
const RESERVED_KEYS: ReadonlySet<string> = new Set([...['A', 'C', 'V', 'X', 'Y', 'Z', 'Q', 'W', 'H', 'M'].map((letter) => `Mod+${letter}`), 'Mod+Shift+Z']);

export type KeyProblem = 'startsSequence' | 'reserved' | 'notAllowed';

/**
 * Why a key string can't be a shortcut, or null when it can. A shortcut is a character, `Shift` with a letter, `Mod` with a character, `Mod+Shift` with a letter, or `g ` followed by a character or `Shift` with a letter.
 * A string not written as `shortcutKey` writes it is not allowed.
 */
export function keyProblem(key: string): KeyProblem | null {
  const inSequence = key.startsWith('g ');
  const match = CHORD.exec(inSequence ? key.slice(2) : key);
  if (match === null) {
    return 'notAllowed';
  }
  const [, mod, shift, name] = match;
  if (/^\p{L}$/u.test(name)) {
    if (name !== (mod || shift ? name.toUpperCase() : name.toLowerCase())) {
      return 'notAllowed';
    }
  } else if (shift) {
    return 'notAllowed';
  }
  if (inSequence) {
    return mod ? 'notAllowed' : null;
  }
  if (key === 'g' || key === 'Shift+G') {
    return 'startsSequence';
  }
  return RESERVED_KEYS.has(key) ? 'reserved' : null;
}

/** The keys the user chose, where they differ from the defaults. Null means no key. */
export type ShortcutKeys = Partial<Record<ShortcutAction, string | null>>;

const ACTIONS = Object.keys(SHORTCUT_ACTIONS) as ShortcutAction[];

export function withoutDefaultKeys(keys: ShortcutKeys): ShortcutKeys {
  return Object.fromEntries(Object.entries(keys).filter(([action, key]) => key !== SHORTCUT_ACTIONS[action as ShortcutAction].defaultKey));
}

/** Keeps what the app can use of saved keys, which may come from an edited backup or another app version. Of two actions with one key, the first listed keeps it. */
export function cleanShortcutKeys(value: unknown): ShortcutKeys {
  if (typeof value !== 'object' || value === null) {
    return {};
  }
  const saved = value as Record<string, unknown>;
  const taken = new Set<string>();
  const keys: ShortcutKeys = {};
  for (const action of ACTIONS) {
    const key = Object.prototype.hasOwnProperty.call(saved, action) ? saved[action] : undefined;
    if (key === null) {
      keys[action] = null;
    } else if (typeof key === 'string' && keyProblem(key) === null && !taken.has(key)) {
      taken.add(key);
      keys[action] = key;
    }
  }
  return withoutDefaultKeys(keys);
}

const keysInEffect = new WeakMap<ShortcutKeys, ReadonlyMap<string, ShortcutAction>>();

/** The action of each key in effect: the saved keys, then the defaults that no saved key took. */
function actionsByKey(saved: ShortcutKeys): ReadonlyMap<string, ShortcutAction> {
  let actions = keysInEffect.get(saved);
  if (actions === undefined) {
    const next = new Map<string, ShortcutAction>();
    for (const action of ACTIONS) {
      const key = saved[action];
      if (typeof key === 'string') {
        next.set(key, action);
      }
    }
    for (const action of ACTIONS) {
      const { defaultKey } = SHORTCUT_ACTIONS[action];
      if (saved[action] === undefined && !next.has(defaultKey)) {
        next.set(defaultKey, action);
      }
    }
    keysInEffect.set(saved, next);
    actions = next;
  }
  return actions;
}

/** The action's key, whether or not single-key shortcuts are on. Null for an action with no key. */
export function keyForAction(action: ShortcutAction, saved: ShortcutKeys): string | null {
  const chosen = saved[action];
  if (chosen !== undefined) {
    return chosen;
  }
  const { defaultKey } = SHORTCUT_ACTIONS[action];
  return actionForKey(defaultKey, saved) === action ? defaultKey : null;
}

export function actionForKey(key: string, saved: ShortcutKeys): ShortcutAction | undefined {
  return actionsByKey(saved).get(key);
}
