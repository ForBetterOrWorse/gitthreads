export type DiffLineKind = 'hunk' | 'added' | 'removed' | 'context';

export type DiffLine = {
  kind: DiffLineKind;
  /** The raw line, including its leading `+`, `-`, or space. */
  text: string;
  /** The leading `+`, `-`, or space. Empty for the hunk header and "No newline" markers. */
  marker: string;
  /** Line number on the old side. Null for added lines, the hunk header, and markers. */
  oldNumber: number | null;
  /** Line number on the new side. Null for removed lines, the hunk header, and markers. */
  newNumber: number | null;
  /** What a screen reader says for the line, such as `Added line 9`. Empty for the hunk header. */
  label: string;
  /** Character ranges of `text` that differ from the paired line on the other side. Empty when unpaired. */
  changed: Array<[start: number, end: number]>;
};

const HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const TOKEN = /\w+|\s+|[^\w\s]/g;
/** Above this many token pairs the exact diff costs too much (a minified line), so the whole middle is marked. */
const MAX_LCS_CELLS = 40_000;

/** Flags the tokens of `a` and `b` that are not in their longest common subsequence. */
function diffTokens(a: string[], b: string[]): [boolean[], boolean[]] {
  const aChanged = a.map(() => true);
  const bChanged = b.map(() => true);
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    aChanged[prefix] = false;
    bChanged[prefix] = false;
    prefix += 1;
  }
  let suffix = 0;
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) {
    aChanged[a.length - 1 - suffix] = false;
    bChanged[b.length - 1 - suffix] = false;
    suffix += 1;
  }
  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  if (aMid.length * bMid.length > MAX_LCS_CELLS) {
    return [aChanged, bChanged];
  }
  const rows = aMid.length + 1;
  const columns = bMid.length + 1;
  const lengths = new Uint16Array(rows * columns);
  for (let i = aMid.length - 1; i >= 0; i -= 1) {
    for (let j = bMid.length - 1; j >= 0; j -= 1) {
      lengths[i * columns + j] = aMid[i] === bMid[j] ? lengths[(i + 1) * columns + j + 1] + 1 : Math.max(lengths[(i + 1) * columns + j], lengths[i * columns + j + 1]);
    }
  }
  for (let i = 0, j = 0; i < aMid.length && j < bMid.length;) {
    if (aMid[i] === bMid[j]) {
      aChanged[prefix + i] = false;
      bChanged[prefix + j] = false;
      i += 1;
      j += 1;
    } else if (lengths[(i + 1) * columns + j] >= lengths[i * columns + j + 1]) {
      i += 1;
    } else {
      j += 1;
    }
  }
  return [aChanged, bChanged];
}

/** Turns per-token flags into character ranges. A run of whitespace between two changed tokens joins them into one range. */
function toRanges(tokens: string[], changed: boolean[], offset: number): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let position = offset;
  let open: [number, number] | null = null;
  tokens.forEach((token, index) => {
    const start = position;
    position += token.length;
    if (changed[index]) {
      if (open) {
        open[1] = position;
      } else {
        open = [start, position];
        ranges.push(open);
      }
    } else if (!(open && /^\s+$/.test(token) && changed[index + 1])) {
      open = null;
    }
  });
  return ranges;
}

/** Character ranges that differ between two lines. Null when nothing is shared, so the whole line is not highlighted. */
function changedRanges(a: string, b: string, offset: number): [Array<[number, number]>, Array<[number, number]>] | null {
  const aTokens = a.match(TOKEN) ?? [];
  const bTokens = b.match(TOKEN) ?? [];
  const [aChanged, bChanged] = diffTokens(aTokens, bTokens);
  if (aChanged.every(Boolean) && bChanged.every(Boolean)) {
    return null;
  }
  return [toRanges(aTokens, aChanged, offset), toRanges(bTokens, bChanged, offset)];
}

export function parseDiffHunk(hunk: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let oldNumber = 0;
  let newNumber = 0;
  const numbers: Array<[number | null, number | null]> = [];

  for (const text of hunk.split('\n')) {
    const header = HEADER.exec(text);
    if (header) {
      oldNumber = Number(header[1]);
      newNumber = Number(header[2]);
      lines.push({ kind: 'hunk', text, marker: '', oldNumber: null, newNumber: null, label: '', changed: [] });
      numbers.push([null, null]);
    } else if (text.startsWith('+')) {
      lines.push({ kind: 'added', text, marker: '+', oldNumber: null, newNumber: null, label: '', changed: [] });
      numbers.push([null, newNumber++]);
    } else if (text.startsWith('-')) {
      lines.push({ kind: 'removed', text, marker: '-', oldNumber: null, newNumber: null, label: '', changed: [] });
      numbers.push([oldNumber++, null]);
    } else if (text.startsWith('\\')) {
      // "\ No newline at end of file" belongs to no line number.
      lines.push({ kind: 'context', text, marker: '', oldNumber: null, newNumber: null, label: '', changed: [] });
      numbers.push([null, null]);
    } else {
      lines.push({ kind: 'context', text, marker: text.slice(0, 1), oldNumber: null, newNumber: null, label: '', changed: [] });
      numbers.push([oldNumber++, newNumber++]);
    }
  }

  // Pair each run of removed lines with the added run right after it, line by line.
  for (let index = 0; index < lines.length;) {
    if (lines[index].kind !== 'removed') {
      index += 1;
      continue;
    }
    const removedStart = index;
    while (lines[index]?.kind === 'removed') {
      index += 1;
    }
    const addedStart = index;
    while (lines[index]?.kind === 'added') {
      index += 1;
    }
    const pairs = Math.min(addedStart - removedStart, index - addedStart);
    for (let offset = 0; offset < pairs; offset += 1) {
      const removed = lines[removedStart + offset];
      const added = lines[addedStart + offset];
      // The offset of 1 skips the leading marker.
      const ranges = changedRanges(removed.text.slice(1), added.text.slice(1), 1);
      if (ranges) {
        [removed.changed, added.changed] = ranges;
      }
    }
  }

  lines.forEach((line, index) => {
    [line.oldNumber, line.newNumber] = numbers[index];
    if (line.kind === 'removed') {
      line.label = `Removed line ${line.oldNumber}`;
    } else if (line.newNumber !== null) {
      line.label = `${line.kind === 'added' ? 'Added line' : 'Line'} ${line.newNumber}`;
    }
  });
  return lines;
}

/** The lines of `newer`, with what changed since `older`. */
export function diffTexts(older: string, newer: string): DiffLine[] {
  const oldLines = older.split(/\r?\n/);
  const newLines = newer.split(/\r?\n/);
  const [removed, added] = diffTokens(oldLines, newLines);
  const hunk = ['@@ -1 +1 @@'];
  for (let i = 0, j = 0; i < oldLines.length || j < newLines.length;) {
    if (i < oldLines.length && removed[i]) {
      hunk.push(`-${oldLines[i]}`);
      i += 1;
    } else if (j < newLines.length && added[j]) {
      hunk.push(`+${newLines[j]}`);
      j += 1;
    } else {
      hunk.push(` ${newLines[j]}`);
      i += 1;
      j += 1;
    }
  }
  return parseDiffHunk(hunk.join('\n')).slice(1);
}
