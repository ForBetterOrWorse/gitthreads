// Tells a maintainer whether GitHub's GraphQL schema changelog has touched the types GitThreads depends on since
// the date recorded in .github/graphql-changelog.json. The audit steps are in docs/api-notes.md, section
// "Timeline types: shown and excluded".
import { readFile } from 'node:fs/promises';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const CHANGELOG_URL = 'https://raw.githubusercontent.com/github/docs/main/src/graphql/data/fpt/changelog.json';
const WATCH_FILE_URL = new URL('../.github/graphql-changelog.json', import.meta.url);

/**
 * @typedef {{ title: string, changes: string[] }} ChangeGroup
 * @typedef {{ date: string, schemaChanges: ChangeGroup[], previewChanges: ChangeGroup[], upcomingChanges: ChangeGroup[] }} ChangelogEntry
 * @typedef {{ checkedThrough: string, schemaNames: string[], upcomingNames: string[] }} Watch
 * @typedef {{ date: string, list: 'schemaChanges' | 'upcomingChanges', change: string }} WatchedChange
 */

const isStringArray = (value) => Array.isArray(value) && value.every((item) => typeof item === 'string');

/**
 * Throws when the changelog is not an array of entries with a string `date` and array change lists, which is how a
 * moved or reshaped file shows up.
 * @param {unknown} changelog
 * @returns {asserts changelog is ChangelogEntry[]}
 */
export function assertChangelogShape(changelog) {
  if (!Array.isArray(changelog)) {
    throw new Error('Changelog JSON is not an array.');
  }
  changelog.forEach((entry, index) => {
    if (typeof entry?.date !== 'string') {
      throw new Error(`Changelog entry ${index} has no string "date".`);
    }
    for (const list of ['schemaChanges', 'previewChanges', 'upcomingChanges']) {
      if (!Array.isArray(entry[list])) {
        throw new Error(`Changelog entry ${entry.date} has no "${list}" array.`);
      }
      for (const group of entry[list]) {
        if (!isStringArray(group?.changes)) {
          throw new Error(`Changelog entry ${entry.date} has a "${list}" group without a "changes" string array.`);
        }
      }
    }
  });
}

/**
 * Throws when the watch file is missing a field.
 * @param {unknown} watch
 * @returns {asserts watch is Watch}
 */
export function assertWatchShape(watch) {
  if (typeof watch?.checkedThrough !== 'string') {
    throw new Error('Watch file has no string "checkedThrough".');
  }
  for (const field of ['schemaNames', 'upcomingNames']) {
    if (!isStringArray(watch[field])) {
      throw new Error(`Watch file has no "${field}" string array.`);
    }
  }
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Whether a change sentence names `name` as a whole type name: as the full text of a `<code>` element, as the type of
 * a `<code>Type.field</code>` reference, or in GitHub's malformed `'<subject><code>phrase</code>Type'` shape.
 * Prose outside `<code>` does not count.
 * @param {string} change
 * @param {string} name
 */
function mentionsName(change, name) {
  for (const [, text] of change.matchAll(/<code>(.*?)<\/code>/g)) {
    if (text === name || text.startsWith(`${name}.`)) {
      return true;
    }
  }
  return new RegExp(`</code>${escapeRegExp(name)}'`).test(change);
}

/**
 * Changes newer than `watch.checkedThrough` that mention a watched name. `schemaNames` are matched in
 * `schemaChanges` and `upcomingChanges`, `upcomingNames` in `upcomingChanges` only. `previewChanges` is ignored.
 * @param {ChangelogEntry[]} changelog
 * @param {Watch} watch
 * @returns {WatchedChange[]}
 */
export function findWatchedChanges(changelog, watch) {
  /** @type {Array<['schemaChanges' | 'upcomingChanges', string[]]>} */
  const lists = [
    ['schemaChanges', watch.schemaNames],
    ['upcomingChanges', [...watch.schemaNames, ...watch.upcomingNames]],
  ];
  const hits = [];
  for (const entry of changelog) {
    if (entry.date <= watch.checkedThrough) {
      continue;
    }
    for (const [list, names] of lists) {
      for (const group of entry[list]) {
        for (const change of group.changes) {
          if (names.some((name) => mentionsName(change, name))) {
            hits.push({ date: entry.date, list, change });
          }
        }
      }
    }
  }
  return hits;
}

/** @param {string} html */
export function stripTags(html) {
  return html
    .replace(/([^\s'(])<code>/g, '$1 <code>')
    .replace(/<\/code>(?=[A-Za-z])/g, '</code> ')
    .replace(/<[^>]+>/g, '')
    .trim();
}

async function main() {
  try {
    const watch = JSON.parse(await readFile(WATCH_FILE_URL, 'utf8'));
    assertWatchShape(watch);

    const response = await fetch(CHANGELOG_URL);
    if (!response.ok) {
      throw new Error(`Fetching ${CHANGELOG_URL} returned HTTP ${response.status}.`);
    }
    const changelog = await response.json();
    assertChangelogShape(changelog);

    const hits = findWatchedChanges(changelog, watch);
    if (hits.length === 0) {
      console.log(`GraphQL schema: no changes to watched types since ${watch.checkedThrough}, newest entry ${changelog[0].date}`);
      return;
    }
    for (const { date, list, change } of hits) {
      console.log(`${date} ${list}: ${stripTags(change)}`);
    }
    console.log(
      `\n${hits.length} change(s) touch watched GraphQL types since ${watch.checkedThrough}, newest entry ${changelog[0].date}. ` +
        'Follow the audit steps in docs/api-notes.md, section "Timeline types: shown and excluded", then set checkedThrough to the newest entry date.'
    );
    process.exitCode = 1;
  } catch (error) {
    console.error(`GraphQL changelog check failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main();
}
