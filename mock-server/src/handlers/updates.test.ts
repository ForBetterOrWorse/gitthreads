import { getResponse } from 'msw';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { afterEach, describe, expect, it } from 'vitest';
import { createUpdateHandlers, readUpdateOptions } from './updates';

const ORIGIN = 'http://127.0.0.1:4010';
const OS = { darwin: 'darwin', win32: 'windows', linux: 'linux' }[process.platform as 'darwin' | 'win32' | 'linux'];
const ARCH = { arm64: 'aarch64', x64: 'x86_64' }[process.arch as 'arm64' | 'x64'];
const KEY = `${OS}-${ARCH}`;

const folders: string[] = [];

async function folder(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'gitthreads-updates-'));
  folders.push(dir);
  await Promise.all(Object.entries(files).map(([name, text]) => writeFile(join(dir, name), text)));
  return dir;
}

afterEach(async () => {
  await Promise.all(folders.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function get(update: Parameters<typeof createUpdateHandlers>[0], path: string) {
  const response = await getResponse(createUpdateHandlers(update), new Request(`${ORIGIN}${path}`), { baseUrl: ORIGIN });
  if (!response) {
    throw new Error(`No handler matched ${path}`);
  }
  return response;
}

describe('update handlers', () => {
  it('should answer 204 when no update is configured', async () => {
    expect((await get(undefined, '/updates/latest.json')).status).toBe(204);
  });

  it('should list each package with its signature under the platform key', async () => {
    const dir = await folder({ 'GitThreads.app.tar.gz': 'app', 'GitThreads.app.tar.gz.sig': 'sig-app\n', 'GitThreads_amd64.deb': 'deb', 'GitThreads_amd64.deb.sig': 'sig-deb' });
    const manifest = (await (await get({ dir, version: '9.9.9' }, '/updates/latest.json')).json()) as { version: string; notes: string; pub_date: string; platforms: Record<string, { url: string; signature: string }> };
    expect(manifest.version).toBe('9.9.9');
    expect(manifest.notes).toBe('Local test build');
    expect(Number.isNaN(Date.parse(manifest.pub_date))).toBe(false);
    expect(manifest.platforms).toEqual({ [KEY]: { url: `${ORIGIN}/updates/GitThreads.app.tar.gz`, signature: 'sig-app' }, [`${KEY}-deb`]: { url: `${ORIGIN}/updates/GitThreads_amd64.deb`, signature: 'sig-deb' } });
  });

  it('should leave out a package without a signature', async () => {
    const dir = await folder({ 'GitThreads.app.tar.gz': 'app', 'GitThreads_amd64.deb': 'deb', 'GitThreads_amd64.deb.sig': 'sig-deb' });
    const manifest = (await (await get({ dir, version: '9.9.9' }, '/updates/latest.json')).json()) as { platforms: Record<string, unknown> };
    expect(manifest.platforms[KEY]).toBeUndefined();
    expect(manifest.platforms[`${KEY}-deb`]).toBeDefined();
  });

  it('should serve a listed package', async () => {
    const dir = await folder({ 'GitThreads_amd64.deb': 'deb-bytes', 'GitThreads_amd64.deb.sig': 'sig' });
    const response = await get({ dir, version: '9.9.9' }, '/updates/GitThreads_amd64.deb');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('deb-bytes');
  });

  it('should refuse a file name that is not in the folder', async () => {
    const dir = await folder({ 'GitThreads_amd64.deb': 'deb', 'GitThreads_amd64.deb.sig': 'sig', 'notes.txt': 'private' });
    const update = { dir, version: '9.9.9' };
    await mkdir(join(dir, 'sub'));
    const statuses: Record<string, number> = {};
    for (const name of ['..%2Fpackage.json', '..%2F..%2Fetc%2Fpasswd', 'notes.txt', 'GitThreads_amd64.deb.sig', 'sub', 'missing.deb']) {
      statuses[name] = (await get(update, `/updates/${name}`)).status;
    }
    expect(Object.values(statuses)).toEqual([404, 404, 404, 404, 404, 404]);
    expect((await get(undefined, '/updates/GitThreads_amd64.deb')).status).toBe(404);
  });
});

describe('readUpdateOptions', () => {
  it('should turn the route on only when both variables are set', () => {
    expect(readUpdateOptions({ MOCK_UPDATE_DIR: '/x', MOCK_UPDATE_VERSION: '2.0.0' })).toEqual({ dir: '/x', version: '2.0.0' });
    expect(readUpdateOptions({ MOCK_UPDATE_DIR: '/x' })).toBeUndefined();
    expect(readUpdateOptions({ MOCK_UPDATE_VERSION: '2.0.0' })).toBeUndefined();
    expect(readUpdateOptions({ MOCK_UPDATE_DIR: '', MOCK_UPDATE_VERSION: '2.0.0' })).toBeUndefined();
  });
});
