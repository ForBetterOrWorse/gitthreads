// Moves the mock accounts' databases and the mock sign-in pointer to the system trash, so the next mock
// launch starts from the sign-in screen with a fresh database. Real accounts' data is never touched.
//
//   node scripts/reset-mock-db.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const MOCK_ITEMS = ['accounts-mock', 'active-account-mock'];
// Only a debug build can open the mock data, so an installed release copy can stay open.
const DEBUG_APP = /target[\\/]debug[\\/](bundle[\\/]macos[\\/]GitThreads\.app[\\/]Contents[\\/]MacOS[\\/])?GitThreads(\.exe)?(["\s]|$)/;

const WINDOWS_LIST_PROCESSES = 'Get-CimInstance Win32_Process | ForEach-Object { $_.CommandLine }';
const WINDOWS_RECYCLE = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName Microsoft.VisualBasic
$item = $env:RESET_ITEM
if (Test-Path -LiteralPath $item -PathType Container) {
  [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($item, 'OnlyErrorDialogs', 'SendToRecycleBin')
} else {
  [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($item, 'OnlyErrorDialogs', 'SendToRecycleBin')
}`;

/**
 * @param {string} script
 * @param {Record<string, string>} [env]
 */
function powershell(script, env = {}) {
  return execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8', env: { ...process.env, ...env } });
}

function dataFolder() {
  const { identifier } = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
  switch (process.platform) {
    case 'darwin':
      return path.join(homedir(), 'Library', 'Application Support', identifier);
    case 'win32':
      return path.join(process.env.APPDATA, identifier);
    default:
      return path.join(homedir(), '.local', 'share', identifier);
  }
}

function isDebugAppRunning() {
  const commands = process.platform === 'win32' ? powershell(WINDOWS_LIST_PROCESSES) : execFileSync('ps', ['-A', '-ww', '-o', 'args='], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  // The same binary serves agents with `--mcp`. That process has no window to quit and only reads.
  return commands.split('\n').some((command) => DEBUG_APP.test(command) && !command.includes('--mcp'));
}

/**
 * Throws unless every path is mock data: directly inside the data folder, with a name ending in `-mock`.
 * Real accounts' data (`accounts`, `active-account`) cannot be rebuilt, so a wrong path stops the whole reset.
 *
 * @param {string} folder
 * @param {string[]} items
 */
export function assertOnlyMockData(folder, items) {
  for (const item of items) {
    if (path.dirname(item) !== folder || !path.basename(item).endsWith('-mock')) {
      throw new Error(`Refusing to reset: ${item} is not mock data. Nothing was moved.`);
    }
  }
}

/** @param {string} item */
function moveToTrash(item) {
  switch (process.platform) {
    case 'darwin':
      execFileSync('/usr/bin/trash', ['-s', item], { stdio: 'inherit' });
      break;
    case 'win32':
      powershell(WINDOWS_RECYCLE, { RESET_ITEM: item });
      break;
    default:
      execFileSync('gio', ['trash', item], { stdio: 'inherit' });
  }
}

function main() {
  if (isDebugAppRunning()) {
    console.error('The development copy of GitThreads is running. Quit it, then run this again.');
    process.exitCode = 1;
    return;
  }
  const folder = dataFolder();
  const mockPaths = MOCK_ITEMS.map((name) => path.join(folder, name));
  assertOnlyMockData(folder, mockPaths);
  const items = mockPaths.filter((item) => existsSync(item));
  if (items.length === 0) {
    console.log(`Nothing to reset: no mock data in ${folder}`);
    return;
  }
  for (const item of items) {
    moveToTrash(item);
    console.log(`Moved to the trash: ${item}`);
  }
  console.log("Real accounts' data was not touched.");
  console.log('Run pnpm dev:mock and sign in with ghp_mainuser, ghp_otheruser, or ghp_emptyuser.');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
