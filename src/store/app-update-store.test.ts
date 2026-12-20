import { beforeEach, describe, expect, it } from 'vitest';
import type { AppUpdateError } from '../ipc/bindings/AppUpdateError';
import type { AppUpdate } from '../ipc/bindings/AppUpdate';
import { emitMockEvent, installTauriMocks } from '../test/tauri-mocks';
import { useAppUpdateStore } from './app-update-store';

const none: AppUpdate = { currentVersion: '0.1.0', ready: null };
const ready: AppUpdate = { currentVersion: '0.1.0', ready: { version: '0.1.1', installsOnQuit: true, waitingSince: '2026-12-16T09:00:00Z' } };

describe('app update store', () => {
  beforeEach(() => {
    useAppUpdateStore.setState({ appUpdate: null, installing: false, installFailures: 0 });
  });

  it('should keep an app-update-changed event that arrives before the first load', async () => {
    installTauriMocks({ get_app_update: () => none });
    await useAppUpdateStore.getState().subscribe();
    await emitMockEvent('app-update-changed', ready);

    await useAppUpdateStore.getState().load();

    expect(useAppUpdateStore.getState().appUpdate).toEqual(ready);
  });

  it.each<[AppUpdateError['kind'], number]>([
    ['installFailed', 1],
    ['offline', 1],
    ['downloadFailed', 1],
    ['notReady', 0],
  ])('should count a %s answer as %i failed installs', async (kind, failures) => {
    installTauriMocks({
      restart_to_update: () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw { kind };
      },
    });

    await useAppUpdateStore.getState().restartToUpdate();

    expect(useAppUpdateStore.getState()).toMatchObject({ installing: false, installFailures: failures });
  });
});
