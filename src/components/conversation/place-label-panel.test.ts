import { describe, expect, it } from 'vitest';
import { placeLabelPanel } from './place-label-panel';

describe('placeLabelPanel', () => {
  it.each([
    { name: 'cover the row with the first labels aligned', rowLeft: 960, expected: { width: 384, alignmentOffset: -148, anchorOffset: -32 } },
    { name: 'narrow the panel to end inside the pane', rowLeft: 1090, expected: { width: 310, alignmentOffset: -18, anchorOffset: -32 } },
  ])('should $name', ({ rowLeft, expected }) => {
    expect(placeLabelPanel({ button: { left: 1100, bottom: 78 }, rowLeft, labelTop: 54, paneRight: 1400 })).toEqual(expected);
  });
});
