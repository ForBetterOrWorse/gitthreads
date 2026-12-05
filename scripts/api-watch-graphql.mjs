// The GraphQL half of the GitHub API watch: whether GitHub's GraphQL schema changelog has touched the types GitThreads
// depends on since the date recorded in `graphql.checkedThrough` of .github/api-watch.json.
import { SourceError, readSource } from './api-watch-source.mjs';

export const CHANGELOG_URL = 'https://raw.githubusercontent.com/github/docs/main/src/graphql/data/fpt/changelog.json';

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

/**
 * @typedef {{ status: 'unchanged', checkedThrough: string, newest: string }
 *   | { status: 'changed', checkedThrough: string, newest: string, hits: WatchedChange[] }
 *   | { status: 'unreadable', url: string, error: string }} GraphqlResult
 */

/**
 * @param {Watch} watch
 * @returns {Promise<GraphqlResult>}
 */
export async function checkGraphql(watch) {
  let changelog;
  try {
    changelog = await readSource(CHANGELOG_URL, assertChangelogShape);
  } catch (error) {
    if (error instanceof SourceError) {
      return { status: 'unreadable', url: error.url, error: error.message };
    }
    throw error;
  }
  const newest = changelog[0].date;
  const hits = findWatchedChanges(changelog, watch);
  if (hits.length === 0) {
    return { status: 'unchanged', checkedThrough: watch.checkedThrough, newest };
  }
  return { status: 'changed', checkedThrough: watch.checkedThrough, newest, hits };
}

/**
 * The report section for the GraphQL check.
 * @param {GraphqlResult} result
 */
export function formatGraphql(result) {
  if (result.status === 'unreadable') {
    return `⚠️ Source unreadable: ${result.url}\n${result.error}\nUpdate the source path or shape check in scripts/api-watch-graphql.mjs.`;
  }
  if (result.status === 'unchanged') {
    return `No change to watched types since ${result.checkedThrough}. Newest entry ${result.newest}.`;
  }
  return result.hits.map(({ date, list, change }) => `- ${date} ${list}: ${stripTags(change)}`).join('\n');
}
