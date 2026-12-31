import { platform } from '@tauri-apps/plugin-os';
import { describe, expect, it, vi } from 'vitest';
import { shortcutKey } from './shortcut-keys';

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
  ])('should name %s', (_name, os, init, expected) => {
    vi.mocked(platform).mockReturnValue(os);

    expect(shortcutKey(new KeyboardEvent('keydown', init))).toBe(expected);
  });
});
