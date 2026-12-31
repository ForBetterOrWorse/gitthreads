import { platform } from '@tauri-apps/plugin-os';
import { SHORTCUT_ACTIONS, type ShortcutAction } from './shortcut-actions';

/** Whether `Mod` (Cmd on macOS, Ctrl elsewhere) is the only modifier held, apart from Shift. Null when Alt or the system's other modifier is held, or during an IME composition. */
export function heldMod(event: KeyboardEvent): boolean | null {
  const isMac = platform() === 'macos';
  if (event.altKey || event.isComposing || (isMac ? event.ctrlKey : event.metaKey)) {
    return null;
  }
  return isMac ? event.metaKey : event.ctrlKey;
}

/** The letter or digit on the pressed key, for a press with Alt, where `event.key` can be another character, such as "å" for Option+A. Null for any other key. */
export function letterOrDigit(event: KeyboardEvent): string | null {
  // `keyCode` follows the keyboard layout and ignores Option. `code` names a place on a US keyboard, so it only stands in when Option types a symbol with a `keyCode` of its own.
  const typed = String.fromCharCode(event.keyCode);
  return /^[A-Z0-9]$/.test(typed) ? typed : (/^(?:Key|Digit)(.)$/.exec(event.code)?.[1] ?? null);
}

/** The press as a key string such as `e`, `Shift+E`, `Mod+K`, `Control+E` (macOS only), `Alt+Shift+E`, `?`, or `Plus`. Null when it can't be a shortcut, as with Space, named keys like Enter, and the Windows key. */
export function shortcutKey(event: KeyboardEvent): string | null {
  const isMac = platform() === 'macos';
  // Space presses buttons and scrolls.
  if (event.isComposing || (!isMac && event.metaKey) || event.key === ' ') {
    return null;
  }
  const mod = isMac ? event.metaKey : event.ctrlKey;
  const prefix = `${mod ? 'Mod+' : ''}${isMac && event.ctrlKey ? 'Control+' : ''}${event.altKey ? 'Alt+' : ''}`;
  if (event.altKey) {
    const name = letterOrDigit(event);
    return name === null ? null : `${prefix}${event.shiftKey ? 'Shift+' : ''}${name}`;
  }
  if (event.key.length !== 1) {
    return null;
  }
  // Shift is already part of any other character, and which keys type it differs between layouts.
  if (!/\p{L}/u.test(event.key)) {
    // Primer's `KeybindingHint` splits a key string on `+`, and draws `Plus` as "+".
    return `${prefix}${event.key === '+' ? 'Plus' : event.key}`;
  }
  // Caps Lock changes the case of `event.key`, so only Shift decides it.
  const letter = prefix !== '' || event.shiftKey ? event.key.toUpperCase() : event.key.toLowerCase();
  return `${prefix}${event.shiftKey ? 'Shift+' : ''}${letter}`;
}

/** Whether the key works while the user types in a text field. Without `Mod`, it types a character or moves the text cursor. Ctrl+Alt types characters on many Windows and Linux layouts. */
export function worksInTextFields(key: string): boolean {
  return key.startsWith('Mod+') && (platform() === 'macos' || !key.includes('Alt+'));
}

/** Whether the key can be the second one after `g`: a character, or `Shift` with a letter. */
export function canFollowG(key: string): boolean {
  return !/^(?:Mod|Control|Alt)\+/.test(key);
}

/** A key or a chord. */
const CHORD = /^(Mod\+)?(Control\+)?(Alt\+)?(Shift\+)?(Plus|[^\s+])$/u;
const RESERVED_KEYS: ReadonlySet<string> = new Set([...['A', 'C', 'V', 'X', 'Y', 'Z', 'Q', 'W', 'H', 'M'].map((letter) => `Mod+${letter}`), 'Mod+Shift+Z', 'Mod+Control+F', 'Mod+Control+Q', 'Mod+Alt+H']);

export type KeyProblem = 'startsSequence' | 'reserved' | 'notAllowed';

/**
 * Why a key string can't be a shortcut, or null when it can. A shortcut is a character, or a character with any of `Mod`, `Control` (macOS only), and `Alt`, or `g ` followed by a character. `Shift` is written only with a letter, or with a digit held with `Alt`, because any other character already includes it. `Alt` takes only letters and digits.
 * A string not written as `shortcutKey` writes it is not allowed.
 */
export function keyProblem(key: string): KeyProblem | null {
  const inSequence = key.startsWith('g ');
  const match = CHORD.exec(inSequence ? key.slice(2) : key);
  if (match === null) {
    return 'notAllowed';
  }
  const [, mod, control, alt, shift, name] = match;
  const held = mod ?? control ?? alt;
  // Elsewhere Ctrl is `Mod`, so a key from a macOS backup could never be pressed.
  if ((inSequence && held) || (control && platform() !== 'macos') || (alt && !/^[A-Z0-9]$/.test(name))) {
    return 'notAllowed';
  }
  if (/^\p{L}$/u.test(name)) {
    if (name !== (held || shift ? name.toUpperCase() : name.toLowerCase())) {
      return 'notAllowed';
    }
  } else if (shift && !alt) {
    return 'notAllowed';
  }
  if (inSequence) {
    return null;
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

/** On many keyboards "+" is Shift and "=", and people press Cmd+= for "Cmd and +". So Zoom in answers to both when it has one of them, unless another action has the other. */
const ZOOM_IN_TWINS: ReadonlyMap<string, string> = new Map([
  ['Mod+=', 'Mod+Plus'],
  ['Mod+Plus', 'Mod+='],
]);

export function actionForKey(key: string, saved: ShortcutKeys): ShortcutAction | undefined {
  const actions = actionsByKey(saved);
  const twin = ZOOM_IN_TWINS.get(key);
  return actions.get(key) ?? (twin !== undefined && actions.get(twin) === 'zoomIn' ? 'zoomIn' : undefined);
}
