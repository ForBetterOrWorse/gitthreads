import { describe, expect, it } from 'vitest';
import { diffTexts, parseDiffHunk } from './diff-hunk';

describe('parseDiffHunk', () => {
  it('should number old and new sides from the @@ header', () => {
    const lines = parseDiffHunk('@@ -8,3 +8,3 @@ fn\n keep\n-old\n+new\n tail');
    expect(lines.map((line) => line.kind)).toEqual(['hunk', 'context', 'removed', 'added', 'context']);
    expect(lines.map((line) => [line.oldNumber, line.newNumber])).toEqual([
      [null, null],
      [8, 8],
      [9, null],
      [null, 9],
      [10, 10],
    ]);
  });

  it('should give "No newline" markers no number', () => {
    const lines = parseDiffHunk('@@ -1,1 +1,1 @@\n-a\n\\ No newline at end of file\n+b');
    expect([lines[2].oldNumber, lines[2].newNumber]).toEqual([null, null]);
    expect([lines[3].oldNumber, lines[3].newNumber]).toEqual([null, 1]);
  });

  it('should mark the differing words of a paired removed and added line', () => {
    const [, removed, added] = parseDiffHunk('@@ -1,1 +1,1 @@\n-sticky with that page itself.\n+sticky with it.');
    expect(removed.changed.map(([start, end]) => removed.text.slice(start, end))).toEqual(['that page itself']);
    expect(added.changed.map(([start, end]) => added.text.slice(start, end))).toEqual(['it']);
  });

  it('should mark each separate change on a line and join changes split only by a space', () => {
    const [, removed, added] = parseDiffHunk('@@ -1,1 +1,1 @@\n-let a = 1 + 2;\n+let b = 1 + 3;');
    expect(removed.changed.map(([start, end]) => removed.text.slice(start, end))).toEqual(['a', '2']);
    expect(added.changed.map(([start, end]) => added.text.slice(start, end))).toEqual(['b', '3']);
    const [, oldLine, newLine] = parseDiffHunk('@@ -1,1 +1,1 @@\n-keep one two end\n+keep three four end');
    expect(oldLine.changed.map(([start, end]) => oldLine.text.slice(start, end))).toEqual(['one two']);
    expect(newLine.changed.map(([start, end]) => newLine.text.slice(start, end))).toEqual(['three four']);
  });

  it('should label lines for screen readers', () => {
    const lines = parseDiffHunk('@@ -8,3 +8,3 @@\n keep\n-old\n+new');
    expect(lines.map((line) => line.label)).toEqual(['', 'Line 8', 'Removed line 9', 'Added line 9']);
  });

  it('should not mark words when the paired lines share nothing', () => {
    const lines = parseDiffHunk('@@ -1,1 +1,1 @@\n-abc\n+xyz');
    expect(lines[1].changed).toEqual([]);
    expect(lines[2].changed).toEqual([]);
  });

  it('should not mark words on unpaired lines', () => {
    const lines = parseDiffHunk('@@ -1,1 +1,2 @@\n+one\n+two');
    expect(lines.every((line) => line.changed.length === 0)).toBe(true);
  });
});

describe('diffTexts', () => {
  it.each([
    { name: 'a changed line', older: 'one\ntwo\nthree', newer: 'one\n2\nthree', lines: [' one', '-two', '+2', ' three'] },
    { name: 'a line added at the end', older: 'one', newer: 'one\ntwo', lines: [' one', '+two'] },
    { name: 'a line removed at the start', older: 'one\ntwo', newer: 'two', lines: ['-one', ' two'] },
    { name: 'line breaks of two kinds', older: 'one\r\ntwo', newer: 'one\ntwo', lines: [' one', ' two'] },
    { name: 'text that looks like a diff', older: '- item\n@@ -1 +1 @@', newer: '- item\n+ item', lines: [' - item', '-@@ -1 +1 @@', '++ item'] },
  ])('should compare $name', ({ older, newer, lines }) => {
    expect(diffTexts(older, newer).map((line) => line.text)).toEqual(lines);
  });
});
