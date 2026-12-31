import { platform } from '@tauri-apps/plugin-os';
import { describe, expect, it, vi } from 'vitest';
import { SHORTCUT_ACTIONS, type ShortcutAction } from './shortcut-actions';
import { actionForKey, cleanShortcutKeys, keyForAction, keyProblem, shortcutKey, type KeyProblem } from './shortcut-keys';

describe('shortcutKey', () => {
  it.each<[string, 'macos' | 'windows', KeyboardEventInit, string | null]>([
    ['a plain letter', 'macos', { key: 'r' }, 'r'],
    ['a plain letter under Caps Lock', 'macos', { key: 'R' }, 'r'],
    ['a letter with Shift', 'macos', { key: 'R', shiftKey: true }, 'Shift+R'],
    ['a letter with Shift under Caps Lock', 'macos', { key: 'r', shiftKey: true }, 'Shift+R'],
    ['a symbol typed with Shift', 'macos', { key: '?', shiftKey: true }, '?'],
    ['Cmd on macOS', 'macos', { key: 'k', metaKey: true }, 'Mod+K'],
    ['Cmd and Shift on macOS', 'macos', { key: 'c', metaKey: true, shiftKey: true }, 'Mod+Shift+C'],
    ['Ctrl on Windows', 'windows', { key: ',', ctrlKey: true }, 'Mod+,'],
    ['Ctrl on macOS', 'macos', { key: 'k', ctrlKey: true }, null],
    ['the Windows key on Windows', 'windows', { key: 'k', metaKey: true }, null],
    ['Alt on macOS', 'macos', { key: 'e', altKey: true }, null],
    ['Ctrl and Alt on Windows', 'windows', { key: 'e', ctrlKey: true, altKey: true }, null],
    ['an IME composition', 'macos', { key: 'e', isComposing: true }, null],
    ['a named key', 'macos', { key: 'Enter' }, null],
    ['the plus key', 'macos', { key: '+', shiftKey: true }, 'Plus'],
    ['the plus key with Ctrl', 'windows', { key: '+', ctrlKey: true }, 'Mod+Plus'],
  ])('should name %s', (_name, os, init, expected) => {
    vi.mocked(platform).mockReturnValue(os);

    expect(shortcutKey(new KeyboardEvent('keydown', init))).toBe(expected);
  });
});

describe('keyProblem', () => {
  it.each<[string, 'macos' | 'windows', KeyboardEventInit]>([
    ['the Up arrow', 'macos', { key: 'ArrowUp' }],
    ['the Down arrow', 'macos', { key: 'ArrowDown' }],
    ['the Left arrow', 'macos', { key: 'ArrowLeft' }],
    ['the Right arrow', 'macos', { key: 'ArrowRight' }],
    ['Enter', 'macos', { key: 'Enter' }],
    ['Tab', 'macos', { key: 'Tab' }],
    ['Escape', 'macos', { key: 'Escape' }],
    ['Back on macOS', 'macos', { key: 'ArrowLeft', metaKey: true }],
    ['Back on Windows', 'windows', { key: 'ArrowLeft', altKey: true }],
    ['a key with Alt', 'windows', { key: 'e', altKey: true }],
    ['a key with Ctrl on macOS', 'macos', { key: 'e', ctrlKey: true }],
    ['Space', 'macos', { key: ' ' }],
    ['Shift and Space', 'macos', { key: ' ', shiftKey: true }],
    ['Cmd and Space', 'macos', { key: ' ', metaKey: true }],
  ])('should get no key string from %s', (_name, os, init) => {
    vi.mocked(platform).mockReturnValue(os);

    expect(shortcutKey(new KeyboardEvent('keydown', init))).toBeNull();
  });

  it.each(['e', '/', '?', '1', 'Plus', 'Shift+E', 'Mod+K', 'Mod+,', 'Mod+Plus', 'Mod+G', 'Mod+Shift+G', 'Mod+Shift+C', 'Mod+Shift+A', 'g n', 'g g', 'g ?', 'g Plus', 'g Shift+N'])('should accept %s', (key) => {
    expect(keyProblem(key)).toBeNull();
  });

  it.each<[string, KeyProblem]>([
    ['g', 'startsSequence'],
    ['Shift+G', 'startsSequence'],
    ...['A', 'C', 'V', 'X', 'Y', 'Z', 'Q', 'W', 'H', 'M'].map((letter): [string, KeyProblem] => [`Mod+${letter}`, 'reserved']),
    ['Mod+Shift+Z', 'reserved'],
    ...['', ' ', 'g ', 'g  ', 'Mod+ ', 'Space', 'Enter', 'Meta+ArrowLeft', 'Alt+E', 'E', 'Shift+e', 'Mod+k', 'Shift+/', '+', 'Mod++', 'Mod+Shift+1', 'g g n', 'g Mod+K', 'G n'].map((key): [string, KeyProblem] => [key, 'notAllowed']),
  ])('should refuse %j as %s', (key, problem) => {
    expect(keyProblem(key)).toBe(problem);
  });

  it('should accept every default key, and give no two actions one key', () => {
    const keys = Object.values(SHORTCUT_ACTIONS).map(({ defaultKey }) => defaultKey);

    expect(keys.filter((key) => keyProblem(key) !== null)).toEqual([]);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('cleanShortcutKeys', () => {
  it.each<[string, unknown, Partial<Record<ShortcutAction, string | null>>]>([
    ['a chosen key and no key', { done: 'g e', read: null }, { done: 'g e', read: null }],
    ['nothing that is an object', 'e', {}],
    ['null', null, {}],
    ['an unknown action', JSON.parse('{"archive":"a","constructor":"c","__proto__":"p","done":"a"}'), { done: 'a' }],
    ['a value that is no key', { done: 3, read: 'Shift+/', unread: 'g' }, {}],
    ['two actions with one key', { read: 'k', done: 'k' }, { done: 'k' }],
    ['a key equal to the default', { done: 'e', read: 'j' }, { read: 'j' }],
    ['a second action with the key another has by default', { done: 'e', read: 'e' }, {}],
  ])('should keep what it can use of %s', (_name, value, expected) => {
    expect(cleanShortcutKeys(value)).toEqual(expected);
  });
});

describe('keyForAction and actionForKey', () => {
  it('should give a saved key to its action and leave the action that had it by default with none', () => {
    const saved = { done: 'r' };

    expect(actionForKey('r', saved)).toBe('done');
    expect(keyForAction('done', saved)).toBe('r');
    expect(keyForAction('read', saved)).toBeNull();
    expect(actionForKey('e', saved)).toBeUndefined();
    expect(keyForAction('unread', saved)).toBe('Shift+R');
  });
});
