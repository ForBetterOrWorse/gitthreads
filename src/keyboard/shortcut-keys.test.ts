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
    ['Ctrl on macOS', 'macos', { key: 'k', ctrlKey: true }, 'Control+K'],
    ['Cmd and Ctrl on macOS', 'macos', { key: 'k', ctrlKey: true, metaKey: true }, 'Mod+Control+K'],
    ['the Windows key on Windows', 'windows', { key: 'k', metaKey: true }, null],
    ['Option, which types another character', 'macos', { key: 'å', code: 'KeyA', keyCode: 65, altKey: true }, 'Alt+A'],
    ['Option on a French keyboard, where A is in the place of Q', 'macos', { key: 'æ', code: 'KeyQ', keyCode: 65, altKey: true }, 'Alt+A'],
    ['Option with a digit that types a symbol on a German keyboard', 'macos', { key: '[', code: 'Digit5', keyCode: 219, altKey: true }, 'Alt+5'],
    ['Option and Shift with a digit', 'macos', { key: '⁄', code: 'Digit1', keyCode: 49, altKey: true, shiftKey: true }, 'Alt+Shift+1'],
    ['Option with a symbol', 'macos', { key: '÷', code: 'Slash', keyCode: 191, altKey: true }, null],
    ['Alt on Windows', 'windows', { key: 'e', keyCode: 69, altKey: true }, 'Alt+E'],
    ['Ctrl and Alt on Windows', 'windows', { key: 'e', keyCode: 69, ctrlKey: true, altKey: true }, 'Mod+Alt+E'],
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
    ['Alt and Space', 'windows', { key: ' ', altKey: true }],
    ['Space', 'macos', { key: ' ' }],
    ['Shift and Space', 'macos', { key: ' ', shiftKey: true }],
    ['Cmd and Space', 'macos', { key: ' ', metaKey: true }],
  ])('should get no key string from %s', (_name, os, init) => {
    vi.mocked(platform).mockReturnValue(os);

    expect(shortcutKey(new KeyboardEvent('keydown', init))).toBeNull();
  });

  it.each(['e', '/', '?', '1', 'Plus', 'Shift+E', 'Mod+K', 'Mod+,', 'Mod+Plus', 'Mod+G', 'Mod+Shift+G', 'Mod+Shift+C', 'Mod+Shift+A', 'Alt+E', 'Alt+1', 'Alt+Shift+1', 'Mod+Alt+Shift+E', 'g n', 'g g', 'g ?', 'g Plus', 'g Shift+N'])(
    'should accept %s',
    (key) => {
      expect(keyProblem(key)).toBeNull();
    }
  );

  it.each<[string, KeyProblem]>([
    ['g', 'startsSequence'],
    ['Shift+G', 'startsSequence'],
    ...['A', 'C', 'V', 'X', 'Y', 'Z', 'Q', 'W', 'H', 'M'].map((letter): [string, KeyProblem] => [`Mod+${letter}`, 'reserved']),
    ['Mod+Shift+Z', 'reserved'],
    ['Mod+Alt+H', 'reserved'],
    ...['', ' ', 'g ', 'g  ', 'Mod+ ', 'Space', 'Enter', 'Meta+ArrowLeft', 'Alt+e', 'Alt+/', 'Alt+Mod+E', 'g Alt+E', 'E', 'Shift+e', 'Mod+k', 'Shift+/', '+', 'Mod++', 'Mod+Shift+1', 'g g n', 'g Mod+K', 'G n'].map((key): [string, KeyProblem] => [
      key,
      'notAllowed',
    ]),
  ])('should refuse %j as %s', (key, problem) => {
    expect(keyProblem(key)).toBe(problem);
  });

  it('should accept Control only on macOS', () => {
    vi.mocked(platform).mockReturnValue('macos');
    expect(keyProblem('Control+E')).toBeNull();
    expect(keyProblem('Mod+Control+F')).toBe('reserved');

    vi.mocked(platform).mockReturnValue('windows');
    expect(keyProblem('Control+E')).toBe('notAllowed');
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

  it.each<[string, Partial<Record<ShortcutAction, string | null>>, ShortcutAction | undefined, ShortcutAction | undefined]>([
    ['its default key', {}, 'zoomIn', 'zoomIn'],
    ['= saved as its key', { zoomIn: 'Mod+=' }, 'zoomIn', 'zoomIn'],
    ['another action on =', { done: 'Mod+=' }, 'zoomIn', 'done'],
    ['another action on +', { done: 'Mod+Plus' }, 'done', undefined],
    ['no key', { zoomIn: null }, undefined, undefined],
  ])('should run Zoom in on both + and = with %s', (_name, saved, plus, equals) => {
    expect(actionForKey('Mod+Plus', saved)).toBe(plus);
    expect(actionForKey('Mod+=', saved)).toBe(equals);
  });
});
