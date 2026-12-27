import { describe, expect, it } from 'vitest';
import { visibleLabelCount } from './visible-label-count';

describe('visibleLabelCount', () => {
  it.each([
    { name: 'show every label when they fill the row exactly', labelWidths: [100, 100], rowWidth: 204, expected: 2 },
    { name: 'leave room for the button when a label is hidden', labelWidths: [100, 100], rowWidth: 203, expected: 1 },
    { name: 'hide a label that fits the row but not beside the button', labelWidths: [50, 50, 50], rowWidth: 150, expected: 1 },
    { name: 'hide every label when the first is too wide', labelWidths: [300, 50], rowWidth: 250, expected: 0 },
  ])('should $name', ({ labelWidths, rowWidth, expected }) => {
    expect(visibleLabelCount({ labelWidths, rowWidth, gap: 4, moreButtonRoom: 48 })).toBe(expected);
  });
});
