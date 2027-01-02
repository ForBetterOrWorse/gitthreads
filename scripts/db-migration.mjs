// Names the migration file a schema change goes in and the version a backup format change needs. Fails
// when a release would ship more than one migration, or when a released migration or sample backup was
// changed. Installed apps have already run the released migrations, and users keep the released backups.
//
//   node scripts/db-migration.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MIGRATIONS_DIR = 'src-tauri/src/db/migrations';
const SAMPLES_DIR = 'src-tauri/src/backup/samples';
const BACKUP_FORMAT_FILE = 'src-tauri/src/backup/format.rs';

/**
 * @typedef {Map<string, string>} Files Each file's name with a hash of its contents.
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

/**
 * @param {string} release The latest release's tag.
 * @param {{ version: number, samples: Files }} released What that release's exports write, and its sample backups.
 * @param {{ version: number, samples: Files }} current The same in the working tree.
 * @returns {{ problems: string[], advice: string }}
 */
export function checkBackups(release, released, current) {
  const problems = [];
  for (const [name, hash] of released.samples) {
    if (!current.samples.has(name)) {
      problems.push(`Backup sample ${name} shipped in ${release} but is missing. Restore it, or merge main if this branch is older than the release.`);
    } else if (current.samples.get(name) !== hash) {
      problems.push(`Backup sample ${name} shipped in ${release} and can't change. Undo the edit. A change to the backup format goes in version ${released.version + 1}.`);
    }
  }
  const action = current.version > released.version ? `Put backup format changes in version ${current.version}, which is unreleased.` : `Raise BACKUP_VERSION to ${released.version + 1} for any change to the backup format.`;
  return { problems, advice: `${release} writes backup version ${released.version}. ${action}` };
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

/** Empty when the release has no such folder. @param {string} release @param {string} dir @returns {Files} */
function releasedFiles(release, dir) {
  const entries = git('ls-tree', release, '--', `${dir}/`).split('\n').filter(Boolean);
  return new Map(
    entries.map((entry) => {
      const [info, path] = entry.split('\t');
      return [basename(path), info.split(' ')[2]];
    })
  );
}

/** @param {string} dir @param {RegExp} pattern @returns {Files} */
function currentFiles(dir, pattern) {
  const names = readdirSync(join(ROOT, dir)).filter((name) => pattern.test(name));
  const hashes = git('hash-object', '--', ...names.map((name) => `${dir}/${name}`)).split('\n');
  return new Map(names.map((name, index) => [name, hashes[index]]));
}

/** @param {string} source The text of `BACKUP_FORMAT_FILE`. */
function backupVersion(source) {
  const match = /const BACKUP_VERSION: u32 = (\d+);/.exec(source);
  if (match === null) {
    throw new Error(`Found no BACKUP_VERSION in ${BACKUP_FORMAT_FILE}.`);
  }
  return Number(match[1]);
}

function main() {
  fetchReleaseTags();
  const [release] = git('tag', '--list', 'v*', '--sort=-version:refname').split('\n');
  if (release === '') {
    throw new Error('Found no release tag to compare with.');
  }
  const migrations = checkMigrations(release, releasedFiles(release, MIGRATIONS_DIR), currentFiles(MIGRATIONS_DIR, /\.sql$/));
  const backups = checkBackups(
    release,
    { version: backupVersion(git('show', `${release}:${BACKUP_FORMAT_FILE}`)), samples: releasedFiles(release, SAMPLES_DIR) },
    { version: backupVersion(readFileSync(join(ROOT, BACKUP_FORMAT_FILE), 'utf8')), samples: currentFiles(SAMPLES_DIR, /^v\d+\./) }
  );
  const problems = [...migrations.problems, ...backups.problems];
  if (problems.length === 0) {
    console.log(`${migrations.advice}\n${backups.advice}`);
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
