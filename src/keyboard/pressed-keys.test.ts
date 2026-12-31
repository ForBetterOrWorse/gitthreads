import { describe, expect, it } from 'vitest';
import { pressedKeys } from './pressed-keys';

describe('pressedKeys', () => {
  it.each<[string, KeyboardEventInit, string | null]>([
    ['Cmd by itself', { key: 'Meta', metaKey: true }, 'Meta'],
    ['Cmd with a letter', { key: 'c', code: 'KeyC', metaKey: true }, 'Meta+c'],
    ['Option with a letter, which types another character', { key: 'å', code: 'KeyA', keyCode: 65, altKey: true }, 'Alt+A'],
    ['Option with a letter that starts an accent', { key: 'Dead', code: 'KeyE', keyCode: 69, altKey: true }, 'Alt+E'],
    ['an arrow', { key: 'ArrowUp', code: 'ArrowUp' }, 'ArrowUp'],
    ['Space', { key: ' ', code: 'Space' }, 'Space'],
    ['Option with the plus key', { key: '+', code: 'Equal', altKey: true, shiftKey: true }, 'Alt+Shift+Plus'],
    ['a key the webview cannot name', { key: 'Unidentified' }, null],
  ])('should name %s', (_name, init, expected) => {
    expect(pressedKeys(new KeyboardEvent('keydown', init))).toBe(expected);
  });
});
