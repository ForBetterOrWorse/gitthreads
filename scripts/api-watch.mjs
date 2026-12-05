// Tells a maintainer whether GitHub's REST or GraphQL API has changed in a way that touches GitThreads, and with
// `--write` advances the recorded markers: `graphql.checkedThrough` and `rest.snapshot` in .github/api-watch.json, and
// the `API_VERSION` line of src-tauri/src/github/mod.rs when GitHub has a newer REST version.
//
//   node scripts/api-watch.mjs [--write] [--report <file>]
//
// Exit codes: 0 when both checks are unchanged, 2 when either changed, 1 when none changed and one is unreadable.
import { readFile, writeFile } from 'node:fs/promises';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { assertWatchShape as assertGraphqlWatchShape, checkGraphql, formatGraphql } from './api-watch-graphql.mjs';
import { assertRestWatchShape, checkRest, readApiVersion, formatRest, writeApiVersion } from './api-watch-rest.mjs';

const WATCH_FILE_URL = new URL('../.github/api-watch.json', import.meta.url);
const MOD_RS_URL = new URL('../src-tauri/src/github/mod.rs', import.meta.url);

/**
 * @typedef {import('./api-watch-graphql.mjs').GraphqlResult} GraphqlResult
 * @typedef {import('./api-watch-rest.mjs').RestResult} RestResult
 */

/**
 * @param {string[]} argv
 * @returns {{ write: boolean, reportPath: string | null }}
 */
export function parseArgs(argv) {
  let write = false;
  let reportPath = null;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--write') {
      write = true;
    } else if (argv[index] === '--report' && argv[index + 1] !== undefined) {
      reportPath = argv[index + 1];
      index += 1;
    } else {
      throw new Error(`Unknown or incomplete argument "${argv[index]}". Usage: node scripts/api-watch.mjs [--write] [--report <file>]`);
    }
  }
  return { write, reportPath };
}

/**
 * @param {Array<'unchanged' | 'changed' | 'unreadable'>} statuses
 * @returns {0 | 1 | 2}
 */
export function exitCodeFor(statuses) {
  if (statuses.includes('changed')) {
    return 2;
  }
  return statuses.includes('unreadable') ? 1 : 0;
}

/**
 * The report, which is also the body of the pull request.
 * @param {GraphqlResult} graphql
 * @param {RestResult} rest
 */
export function formatReport(graphql, rest) {
  return `## REST\n${formatRest(rest)}\n\n## GraphQL\n${formatGraphql(graphql)}\n\n## How to handle\nSee docs/api-notes.md, "API change watch".\n`;
}

/**
 * The updates `--write` applies. Each API's marker moves only when its own check changed.
 * @param {{ watch: any, modRs: string, graphql: GraphqlResult, rest: RestResult }} input
 * @returns {{ watch: any, modRs: string }}
 */
export function applyUpdates({ watch, modRs, graphql, rest }) {
  if (graphql.status !== 'changed' && rest.status !== 'changed') {
    return { watch, modRs };
  }
  const updated = JSON.parse(JSON.stringify(watch));
  let updatedModRs = modRs;
  if (graphql.status === 'changed') {
    updated.graphql.checkedThrough = graphql.newest;
  }
  if (rest.status === 'changed') {
    updated.rest.snapshot = rest.snapshot;
    if (rest.newVersion) {
      updatedModRs = writeApiVersion(modRs, rest.newVersion);
    }
  }
  return { watch: updated, modRs: updatedModRs };
}

async function main() {
  try {
    const { write, reportPath } = parseArgs(process.argv.slice(2));
    const watch = JSON.parse(await readFile(WATCH_FILE_URL, 'utf8'));
    assertGraphqlWatchShape(watch.graphql);
    assertRestWatchShape(watch.rest);
    const modRs = await readFile(MOD_RS_URL, 'utf8');

    const [graphql, rest] = await Promise.all([checkGraphql(watch.graphql), checkRest(readApiVersion(modRs), watch.rest)]);
    const report = formatReport(graphql, rest);
    console.log(report);
    if (reportPath) {
      await writeFile(reportPath, report);
    }
    if (write) {
      const updated = applyUpdates({ watch, modRs, graphql, rest });
      if (updated.watch !== watch) {
        await writeFile(WATCH_FILE_URL, `${JSON.stringify(updated.watch, null, 2)}\n`);
      }
      if (updated.modRs !== modRs) {
        await writeFile(MOD_RS_URL, updated.modRs);
      }
    }
    process.exitCode = exitCodeFor([graphql.status, rest.status]);
  } catch (error) {
    console.error(`API watch failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main();
}
