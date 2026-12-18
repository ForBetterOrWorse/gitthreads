// Fails when a Tauri crate and its JS package are on different minor releases, which the Tauri build
// refuses ("Found version mismatched Tauri packages"). Pairs the `tauri` crate with `@tauri-apps/api`
// and each `tauri-plugin-<name>` crate with `@tauri-apps/plugin-<name>`, like the Tauri CLI, and checks
// every copy in the lockfiles, nested ones included.
//
//   node scripts/check-tauri-versions.mjs
import { readFile } from 'node:fs/promises';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

const CARGO_LOCK_URL = new URL('../src-tauri/Cargo.lock', import.meta.url);
const PNPM_LOCK_URL = new URL('../pnpm-lock.yaml', import.meta.url);

/**
 * @typedef {{ crate: string, crateVersion: string, npmPackage: string, npmVersion: string }} Mismatch
 */

/**
 * @param {string} cargoLock
 * @returns {Map<string, Set<string>>} Each `tauri` or `tauri-plugin-*` crate with its locked versions.
 */
function tauriCrates(cargoLock) {
  const crates = new Map();
  for (const match of cargoLock.matchAll(/^name = "(tauri(?:-plugin-[a-z0-9-]+)?)"\nversion = "([^"]+)"$/gm)) {
    const [, name, version] = match;
    crates.set(name, (crates.get(name) ?? new Set()).add(version));
  }
  return crates;
}

/**
 * @param {string} pnpmLock
 * @returns {Map<string, Set<string>>} Each `@tauri-apps/api` or `@tauri-apps/plugin-*` package with its locked versions.
 */
function tauriPackages(pnpmLock) {
  const packages = new Map();
  for (const match of pnpmLock.matchAll(/^ {2}'(@tauri-apps\/(?:api|plugin-[a-z0-9-]+))@(\d[^'(]*)':/gm)) {
    const [, name, version] = match;
    packages.set(name, (packages.get(name) ?? new Set()).add(version));
  }
  return packages;
}

/** @param {string} crate */
function npmPackageFor(crate) {
  return crate === 'tauri' ? '@tauri-apps/api' : crate.replace(/^tauri-plugin-/, '@tauri-apps/plugin-');
}

/** @param {string} version */
function minorRelease(version) {
  return version.split('.').slice(0, 2).join('.');
}

/**
 * @param {string} cargoLock The contents of src-tauri/Cargo.lock.
 * @param {string} pnpmLock The contents of pnpm-lock.yaml.
 * @returns {Mismatch[]} Every crate and JS package pair on different minor releases. A crate with no JS
 *   package, or a JS package with no crate, is not a pair.
 */
export function findMismatches(cargoLock, pnpmLock) {
  const packages = tauriPackages(pnpmLock);
  const mismatches = [];
  for (const [crate, crateVersions] of tauriCrates(cargoLock)) {
    const npmPackage = npmPackageFor(crate);
    for (const crateVersion of crateVersions) {
      for (const npmVersion of packages.get(npmPackage) ?? []) {
        if (minorRelease(crateVersion) !== minorRelease(npmVersion)) {
          mismatches.push({ crate, crateVersion, npmPackage, npmVersion });
        }
      }
    }
  }
  return mismatches;
}

async function main() {
  const [cargoLock, pnpmLock] = await Promise.all([readFile(CARGO_LOCK_URL, 'utf8'), readFile(PNPM_LOCK_URL, 'utf8')]);
  const mismatches = findMismatches(cargoLock, pnpmLock);
  if (mismatches.length === 0) {
    console.log('Every Tauri crate is on the same minor release as its JS package.');
    return;
  }
  for (const { crate, crateVersion, npmPackage, npmVersion } of mismatches) {
    console.error(`${crate} ${crateVersion} and ${npmPackage} ${npmVersion} are on different minor releases.`);
  }
  console.error('The Tauri build refuses this. Move both to the same minor release in one change.');
  process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
