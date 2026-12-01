import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { http, HttpResponse, type RequestHandler } from 'msw';

export interface UpdateOptions {
  /** The folder that holds the packages and their `.sig` files, as the release build writes them. */
  dir: string;
  version: string;
}

/** The update route is on only when both variables are set. */
export function readUpdateOptions(env: Record<string, string | undefined>): UpdateOptions | undefined {
  const { MOCK_UPDATE_DIR: dir, MOCK_UPDATE_VERSION: version } = env;
  return dir && version ? { dir, version } : undefined;
}

const OS_NAMES: Partial<Record<NodeJS.Platform, string>> = { darwin: 'darwin', win32: 'windows', linux: 'linux' };
const ARCH_NAMES: Partial<Record<NodeJS.Architecture, string>> = { arm64: 'aarch64', x64: 'x86_64' };

/** The manifest key of a package: the app asks for `{os}-{arch}-{installer}` first, then `{os}-{arch}`. A `.deb` is the only package that needs the installer in its key, because it shares the OS and architecture with the AppImage. */
function platformKey(fileName: string): string | null {
  const os = OS_NAMES[process.platform];
  const arch = ARCH_NAMES[process.arch];
  if (os === undefined || arch === undefined) {
    return null;
  }
  if (fileName.endsWith('.app.tar.gz') || fileName.endsWith('-setup.exe') || fileName.endsWith('.AppImage')) {
    return `${os}-${arch}`;
  }
  return fileName.endsWith('.deb') ? `${os}-${arch}-deb` : null;
}

/** The package files in `dir`, sorted, with each one's signature. A package without its `.sig` is left out. */
async function listPackages(dir: string): Promise<{ name: string; key: string; signature: string }[]> {
  const names = (await readdir(dir)).sort();
  const packages = [];
  for (const name of names) {
    const key = platformKey(name);
    if (key === null || !names.includes(`${name}.sig`)) {
      continue;
    }
    packages.push({ name, key, signature: (await readFile(join(dir, `${name}.sig`), 'utf8')).trim() });
  }
  return packages;
}

/** A locally signed update for the app's end-to-end check. The manifest is built from the folder when a request arrives. */
export function createUpdateHandlers(update: UpdateOptions | undefined): RequestHandler[] {
  return [
    http.get('/updates/latest.json', async ({ request }) => {
      if (update === undefined) {
        return new HttpResponse(null, { status: 204 });
      }
      const { origin } = new URL(request.url);
      const platforms: Record<string, { url: string; signature: string }> = {};
      for (const { name, key, signature } of await listPackages(update.dir)) {
        platforms[key] ??= { url: `${origin}/updates/${encodeURIComponent(name)}`, signature };
      }
      return HttpResponse.json({ version: update.version, notes: 'Local test build', pub_date: new Date().toISOString(), platforms });
    }),

    http.get('/updates/:name', async ({ params }) => {
      // Only a name from the folder's own listing is read, so request input never reaches a path join.
      const listed = update === undefined ? undefined : (await listPackages(update.dir)).find(({ name }) => name === params.name);
      if (update === undefined || listed === undefined) {
        return new HttpResponse(null, { status: 404 });
      }
      return new HttpResponse(await readFile(join(update.dir, listed.name)), { headers: { 'content-type': 'application/octet-stream' } });
    }),
  ];
}
