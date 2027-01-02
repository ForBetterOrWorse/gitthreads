// Names the migration file a schema change goes in, and fails when a release would ship more than one
// migration or a released migration was changed. Installed apps have already run the released files.
// Also fails when the backup format changed without a new version, and, from 1.0.0 on, when a format
// that a stable release writes has no sample backup.
//
//   node scripts/db-migration.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MIGRATIONS_DIR = 'src-tauri/src/db/migrations';
const BACKUP_DIR = 'src-tauri/src/backup';
const SAMPLES_DIR = `${BACKUP_DIR}/samples`;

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
 * @typedef {object} Backups
 * @property {string} app The app's version.
 * @property {number} version The version an export writes.
 * @property {string} format The list of the format's fields and values. Empty when a release has none.
 * @property {Files} samples The sample backups.
 */

/** @param {string} app */
function isStable(app) {
  return Number.parseInt(app, 10) >= 1;
}

/**
 * @param {Backups} released The latest release.
 * @param {Backups} current The working tree.
 * @returns {string[]} The problems.
 */
export function checkBackups(released, current) {
  const problems = [];
  if (released.format !== '' && current.format !== released.format && current.version <= released.version) {
    problems.push(`The backup format differs from ${released.app}. Raise BACKUP_VERSION in ${BACKUP_DIR}/format.rs to ${released.version + 1}.`);
  }
  if (isStable(released.app)) {
    for (const [name, hash] of released.samples) {
      if (current.samples.get(name) !== hash) {
        problems.push(`The sample backup ${name} shipped in ${released.app} and can't change or go missing, because users have files like it. Restore it.`);
      }
    }
  }
  const sample = `v${current.version}.json`;
  if (isStable(current.app) && !current.samples.has(sample)) {
    problems.push(
      `Every format from 1.0.0 on stays supported, so it needs a sample backup, and ${sample} is missing. Write it with \`GITTHREADS_WRITE_BACKUP_SAMPLE=1 cargo test --manifest-path src-tauri/Cargo.toml should_import_every_sample_backup\`, and merge it into main.`
    );
  }
  return problems;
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

/** Empty when there is no such folder. @param {string} dir @param {string} extension @returns {Files} */
function currentFiles(dir, extension) {
  const path = join(ROOT, dir);
  const names = existsSync(path) ? readdirSync(path).filter((name) => name.endsWith(extension)) : [];
  return new Map(names.map((name) => [name, git('hash-object', '--', `${dir}/${name}`)]));
}

/** @param {string} source The text of the file that defines the backup format. */
function backupVersion(source) {
  const match = /const BACKUP_VERSION: u32 = (\d+);/.exec(source);
  if (match === null) {
    throw new Error('Found no BACKUP_VERSION.');
  }
  return Number(match[1]);
}

/** @param {string} release @returns {Backups} */
function releasedBackups(release) {
  const list = `${BACKUP_DIR}/format.txt`;
  return {
    app: release.slice(1),
    version: backupVersion(git('show', `${release}:${BACKUP_DIR}/format.rs`)),
    format: releasedFiles(release, BACKUP_DIR).has('format.txt') ? git('show', `${release}:${list}`) : '',
    samples: releasedFiles(release, SAMPLES_DIR),
  };
}

/** @returns {Backups} */
function currentBackups() {
  /** @param {string} path */
  const read = (path) => readFileSync(join(ROOT, path), 'utf8').trim();
  return {
    app: JSON.parse(read('package.json')).version,
    version: backupVersion(read(`${BACKUP_DIR}/format.rs`)),
    format: read(`${BACKUP_DIR}/format.txt`),
    samples: currentFiles(SAMPLES_DIR, '.json'),
  };
}

function main() {
  fetchReleaseTags();
  const [release] = git('tag', '--list', 'v*', '--sort=-version:refname').split('\n');
  if (release === '') {
    throw new Error('Found no release tag to compare with.');
  }
  const migrations = checkMigrations(release, releasedFiles(release, MIGRATIONS_DIR), currentFiles(MIGRATIONS_DIR, '.sql'));
  const problems = [...migrations.problems, ...checkBackups(releasedBackups(release), currentBackups())];
  if (problems.length === 0) {
    console.log(migrations.advice);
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
