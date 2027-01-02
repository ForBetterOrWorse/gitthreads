import { describe, expect, it } from 'vitest';
import { dailyTip, type TipConditions } from './tips';

const ALL_APPLY: TipConditions = { shortcutsOn: true, shortcutKeys: {}, sidebarOpen: true, doneListOff: true, noAutoDoneRules: true };

const ALL_TIPS = ['command-palette', 'reminder', 'collapse-sidebar', 'auto-done', 'all-shortcuts', 'select-range', 'pane-keys', 'done-list', 'close-thread', 'desktop-alerts', 'arrow-keys', 'clear-selection', 'row-actions'];

/** The tips of `count` days in a row. The span starts before a daylight saving change in both the US and Europe. */
function tipsOf(count: number, conditions: TipConditions): string[] {
  return Array.from({ length: count }, (_, index) => dailyTip(new Date(2026, 2, 1 + index), conditions).id);
}

describe('dailyTip', () => {
  it('should show every tip once before it starts over in the same order', () => {
    const tips = tipsOf(40, ALL_APPLY);
    expect(new Set(tips.slice(0, 13))).toEqual(new Set(ALL_TIPS));
    expect(tips.slice(13)).toEqual(tips.slice(0, 27));
  });

  it('should give the same tip all day', () => {
    expect(dailyTip(new Date(2026, 2, 1, 23, 59), ALL_APPLY)).toBe(dailyTip(new Date(2026, 2, 1), ALL_APPLY));
  });

  it.each<[string, Partial<TipConditions>, string[]]>([
    ['shortcuts are off', { shortcutsOn: false }, ['command-palette', 'collapse-sidebar', 'all-shortcuts', 'pane-keys']],
    ['a key that a tip names is gone', { shortcutKeys: { secondPane: null } }, ['pane-keys']],
    ['the sidebar is collapsed', { sidebarOpen: false }, ['collapse-sidebar']],
    ['the Done list is on', { doneListOff: false }, ['done-list']],
    ['the user has an Auto-done rule', { noAutoDoneRules: false }, ['auto-done']],
  ])('should leave out only the tips that do not apply when %s', (_label, change, left) => {
    // More days than tips, so a tip that should be left out would have its turn.
    expect(new Set(tipsOf(40, { ...ALL_APPLY, ...change }))).toEqual(new Set(ALL_TIPS.filter((id) => !left.includes(id))));
  });
});
