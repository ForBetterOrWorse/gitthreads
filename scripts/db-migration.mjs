// Names the migration file a schema change goes in, and fails when a release would ship more than one
// migration or a released migration was changed. Installed apps have already run the released files.
//
//   node scripts/db-migration.mjs
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MIGRATIONS_DIR = 'src-tauri/src/db/migrations';

/**
 * @typedef {Map<string, string>} Files Each migration's file name with a hash of its contents.
 */

/**
 * @param {string} release The latest release's tag.
 * @param {Files} released The migrations in that release.
 * @param {Files} current The migrations in the working tree.
 * @returns {{ problems: string[], advice: string }}
 */
export function checkMigrations(release, released, current) {
  const problems = [];
  for (const [name, hash] of released) {
    if (!current.has(name)) {
      problems.push(`${name} shipped in ${release} but is missing. Restore it, or merge main if this branch is older than the release.`);
    } else if (current.get(name) !== hash) {
      problems.push(`${name} shipped in ${release} and can't change. Undo the edit and put the change in the unreleased migration.`);
    }
  }
  const unreleased = [...current.keys()].filter((name) => !released.has(name)).sort();
  if (unreleased.length > 1) {
    problems.push(`A release ships one migration, but ${unreleased.join(' and ')} are all unreleased. Move their SQL into ${unreleased[0]} and delete the rest.`);
  }
  const last = [...released.keys()].sort().at(-1);
  const next = String(Number.parseInt(last, 10) + 1).padStart(4, '0');
  const action = unreleased.length === 0 ? `Add ${next}_<slug>.sql for a schema change.` : `Put schema changes in ${unreleased[0]}, which is unreleased.`;
  return { problems, advice: `${release} ends at ${last}. ${action}` };
}

/** @param {string[]} args */
function git(...args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
}

/** Releases are tagged on GitHub, so a local clone doesn't know the newest one until it fetches. */
function fetchReleaseTags() {
  try {
    git('fetch', '--quiet', 'origin', 'refs/tags/v*:refs/tags/v*');
  } catch {
    console.warn("Couldn't fetch the release tags, so this uses the ones already here. A newer release may be missing.");
  }
}

/** @param {string} release @returns {Files} */
function releasedMigrations(release) {
  const entries = git('ls-tree', `${release}:${MIGRATIONS_DIR}`).split('\n');
  return new Map(
    entries.map((entry) => {
      const [info, name] = entry.split('\t');
      return [name, info.split(' ')[2]];
    })
  );
}

/** @returns {Files} */
function currentMigrations() {
  const names = readdirSync(join(ROOT, MIGRATIONS_DIR)).filter((name) => name.endsWith('.sql'));
  const hashes = git('hash-object', '--', ...names.map((name) => `${MIGRATIONS_DIR}/${name}`)).split('\n');
  return new Map(names.map((name, index) => [name, hashes[index]]));
}

function main() {
  fetchReleaseTags();
  const [release] = git('tag', '--list', 'v*', '--sort=-version:refname').split('\n');
  if (release === '') {
    throw new Error('Found no release tag to compare with.');
  }
  const { problems, advice } = checkMigrations(release, releasedMigrations(release), currentMigrations());
  if (problems.length === 0) {
    console.log(advice);
    return;
  }
  for (const problem of problems) {
    console.error(problem);
  }
  process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
