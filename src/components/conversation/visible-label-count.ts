type LabelRow = {
  /** The width of each label, in order. */
  labelWidths: number[];
  rowWidth: number;
  gap: number;
  /** The room the "+N" button needs, with the gap before it. */
  moreButtonRoom: number;
};

/** How many labels fit in one row. The "+N" button takes its room only when some don't. */
export function visibleLabelCount({ labelWidths, rowWidth, gap, moreButtonRoom }: LabelRow): number {
  const ends = labelWidths.map((_, index) => labelWidths.slice(0, index + 1).reduce((sum, width) => sum + width, index * gap));
  if (ends.every((end) => end <= rowWidth)) {
    return labelWidths.length;
  }
  return ends.filter((end) => end + moreButtonRoom <= rowWidth).length;
}
