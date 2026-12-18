import { findMismatches } from './check-tauri-versions.mjs';

function cargoLock(crates: Record<string, string>) {
  return Object.entries(crates)
    .map(([name, version]) => `[[package]]\nname = "${name}"\nversion = "${version}"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n`)
    .join('\n');
}

function pnpmLock(packages: [string, string][]) {
  const keys = packages.map(([name, version]) => `  '${name}@${version}':\n    resolution: {integrity: sha512-x}\n`).join('\n');
  return `lockfileVersion: '9.0'\n\npackages:\n\n${keys}`;
}

describe('findMismatches', () => {
  it.each<[string, Record<string, string>, [string, string][], string[]]>([
    ['the same minor release', { tauri: '2.13.0' }, [['@tauri-apps/api', '2.13.0']], []],
    ['different patch releases', { tauri: '2.13.1' }, [['@tauri-apps/api', '2.13.0']], []],
    ['a JS API on a newer minor release', { tauri: '2.12.5' }, [['@tauri-apps/api', '2.13.0']], ['tauri 2.12.5 / @tauri-apps/api 2.13.0']],
    ['a crate on a newer minor release', { tauri: '2.14.0' }, [['@tauri-apps/api', '2.13.0']], ['tauri 2.14.0 / @tauri-apps/api 2.13.0']],
    [
      'a second, nested copy of the JS API',
      { tauri: '2.13.0' },
      [
        ['@tauri-apps/api', '2.13.0'],
        ['@tauri-apps/api', '2.14.0'],
      ],
      ['tauri 2.13.0 / @tauri-apps/api 2.14.0'],
    ],
    ['a plugin pair on different minor releases', { 'tauri-plugin-os': '2.4.0' }, [['@tauri-apps/plugin-os', '2.5.0']], ['tauri-plugin-os 2.4.0 / @tauri-apps/plugin-os 2.5.0']],
    ['a plugin crate with no JS package', { 'tauri-plugin-updater': '2.14.1' }, [['@tauri-apps/api', '2.13.0']], []],
    ['an unrelated Tauri crate', { 'tauri-utils': '2.11.0' }, [['@tauri-apps/api', '2.13.0']], []],
  ])('should find the mismatches for %s', (_case, crates, packages, expected) => {
    const mismatches = findMismatches(cargoLock(crates), pnpmLock(packages));
    expect(mismatches.map((m) => `${m.crate} ${m.crateVersion} / ${m.npmPackage} ${m.npmVersion}`)).toEqual(expected);
  });
});
