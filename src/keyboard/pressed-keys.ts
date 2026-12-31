import { letterOrDigit } from './shortcut-keys';

const MODIFIER_KEYS: ReadonlySet<string> = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta']);

/** Whether the press is a modifier by itself. */
export function isModifierPress(event: KeyboardEvent): boolean {
  return MODIFIER_KEYS.has(event.key);
}

/** The key as its keycap names it. Null for a press the webview doesn't identify. */
function keyName(event: KeyboardEvent): string | null {
  const name = event.altKey ? letterOrDigit(event) : null;
  if (name !== null) {
    return name;
  }
  if (event.key === ' ') {
    return 'Space';
  }
  if (event.key === '+') {
    return 'Plus';
  }
  return event.key === 'Dead' || event.key === 'Unidentified' ? null : event.key;
}

/** Every key held in the press, in the format Primer's `KeybindingHint` takes, whether or not it can be a shortcut. Null when none can be named. */
export function pressedKeys(event: KeyboardEvent): string | null {
  const parts = [event.ctrlKey && 'Control', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Meta', !isModifierPress(event) && keyName(event)];
  return parts.filter(Boolean).join('+') || null;
}
