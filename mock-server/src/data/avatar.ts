import { createHash } from 'node:crypto';

const GRID = 5;
const CELL = 70;
const PADDING = 35;
const SIZE = GRID * CELL + PADDING * 2;
const BACKGROUND = '#f0f0f0';

function nibble(hash: string, index: number): number {
  return Number.parseInt(hash[index], 16);
}

function ratio(hash: string, start: number, end: number): number {
  return Number.parseInt(hash.slice(start, end), 16) / (16 ** (end - start) - 1);
}

/**
 * A GitHub-style identicon (a mirrored 5x5 grid in one color on light gray) generated from the login,
 * so mock data looks like GitHub without pointing at a real account's photo.
 */
export function mockAvatarUrl(login: string): string {
  const hash = createHash('md5').update(login).digest('hex');
  const hue = Math.round(ratio(hash, 25, 28) * 360);
  const saturation = Math.round(45 - ratio(hash, 28, 30) * 15);
  const lightness = Math.round(75 - ratio(hash, 30, 32) * 20);
  const color = `hsl(${hue},${saturation}%,${lightness - 20}%)`;

  const cells: string[] = [];
  const halfWidth = Math.ceil(GRID / 2);
  for (let index = 0; index < halfWidth * GRID; index += 1) {
    if (nibble(hash, index) % 2 !== 0) {
      continue;
    }
    const column = Math.floor(index / GRID);
    const row = index % GRID;
    for (const x of new Set([column, GRID - 1 - column])) {
      cells.push(`<rect x="${PADDING + x * CELL}" y="${PADDING + row * CELL}" width="${CELL}" height="${CELL}"/>`);
    }
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SIZE} ${SIZE}" shape-rendering="crispEdges"><rect width="${SIZE}" height="${SIZE}" fill="${BACKGROUND}"/><g fill="${color}">${cells.join('')}</g></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}
