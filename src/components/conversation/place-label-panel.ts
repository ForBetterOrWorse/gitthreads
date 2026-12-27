/** The panel's padding in the stylesheet, in px. */
const PANEL_PADDING = 8;
const MAX_WIDTH = 384;

type PanelPlacement = {
  width: number;
  /** From the button's left edge to the panel's. */
  alignmentOffset: number;
  /** From the button's bottom edge to the panel's top. */
  anchorOffset: number;
};

/**
 * Puts the panel over the row, with its first label where the row has it, so the row seems to unfold. It ends inside the pane,
 * because Primer flips a panel that passes the window's edge toward the thread list.
 */
export function placeLabelPanel({ button, rowLeft, labelTop, paneRight }: { button: Pick<DOMRect, 'left' | 'bottom'>; rowLeft: number; labelTop: number; paneRight: number }): PanelPlacement {
  const left = rowLeft - PANEL_PADDING;
  return {
    width: Math.min(MAX_WIDTH, paneRight - PANEL_PADDING - left),
    alignmentOffset: left - button.left,
    anchorOffset: labelTop - PANEL_PADDING - button.bottom,
  };
}
