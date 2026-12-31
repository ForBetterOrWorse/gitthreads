import { describe, expect, it } from 'vitest';
import { matchesShortcut } from './shortcut-filter';

describe('matchesShortcut', () => {
  it.each([
    // Query, name, key, matches on macOS, matches on Windows
    ['READ', 'Mark as read', 'r', true, true],
    [' mark as ', 'Mark as read', null, true, true],
    ['bookmark', 'Mark as read', 'r', false, false],
    ['Shift+M', 'Subscribe', 'Shift+M', true, true],
    ['shift m', 'Subscribe', 'Shift+M', true, true],
    ['⇧m', 'Subscribe', 'Shift+M', true, true],
    ['shift m', 'Unsubscribe', 'm', false, false],
    ['Cmd+K', 'Open the command palette', 'Mod+K', true, false],
    ['Cmd+', 'Search', 'Mod+K', true, false],
    ['command k', 'Search', 'Mod+K', true, false],
    ['⌘K', 'Search', 'Mod+K', true, false],
    ['Ctrl+K', 'Search', 'Mod+K', false, true],
    ['⌃K', 'Search', 'Mod+K', false, true],
    ['⌘ ⇧ c', 'Copy link', 'Mod+Shift+C', true, false],
    ['control e', 'Search', 'Control+E', true, true],
    ['Option+E', 'Search', 'Alt+E', true, false],
    ['alt e', 'Search', 'Alt+E', true, true],
    ['g n', 'Go to Inbox', 'g n', true, true],
    ['gn', 'Go to Inbox', 'g n', true, true],
    ['+', 'Zoom', 'Plus', true, true],
    ['+', 'Mark as read', 'r', false, false],
    ['r', 'Zoom', null, false, false],
  ] as const)('should match "%s" against %s with key %s', (query, label, key, onMac, onWindows) => {
    expect(matchesShortcut(query, label, key, true)).toBe(onMac);
    expect(matchesShortcut(query, label, key, false)).toBe(onWindows);
  });
});
