// Moves the source maps out of `dist`, so the installed app doesn't ship them. The release
// workflow attaches the `source-maps` folder to the release, and a maintainer uses it to turn the
// minified positions in a logged webview error back into source lines.
//
//   node scripts/move-source-maps.mjs
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const DIST = new URL('../dist/', import.meta.url);
const SOURCE_MAPS = new URL('../source-maps/', import.meta.url);

/**
 * @param {URL} dir
 * @returns {Promise<string[]>} The paths of the `.map` files under `dir`, relative to it.
 */
async function findMaps(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile() && entry.name.endsWith('.map')).map((entry) => path.relative(fileURLToPath(dir), path.join(entry.parentPath, entry.name)));
}

async function main() {
  const maps = await findMaps(DIST);
  if (maps.length === 0) {
    throw new Error('The build produced no source maps. Check build.sourcemap in vite.config.ts.');
  }
  // A folder left by an earlier build would put old maps in this release.
  await rm(SOURCE_MAPS, { recursive: true, force: true });
  for (const map of maps) {
    const target = new URL(map, SOURCE_MAPS);
    await mkdir(new URL('./', target), { recursive: true });
    await rename(new URL(map, DIST), target);
  }
  process.stdout.write(`Moved ${maps.length} source maps out of dist.\n`);
}

await main();
