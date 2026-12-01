import { beforeEach, describe, expect, it } from 'vitest';
import type { AppUpdate } from '../ipc/bindings/AppUpdate';
import { emitMockEvent, installTauriMocks } from '../test/tauri-mocks';
import { useAppUpdateStore } from './app-update-store';

const none: AppUpdate = { currentVersion: '0.1.0', ready: null };
const ready: AppUpdate = { currentVersion: '0.1.0', ready: { version: '0.1.1', installsOnQuit: true } };

describe('app update store', () => {
  beforeEach(() => {
    useAppUpdateStore.setState({ appUpdate: null });
  });

  it('should keep an app-update-changed event that arrives before the first load', async () => {
    installTauriMocks({ get_app_update: () => none });
    await useAppUpdateStore.getState().subscribe();
    await emitMockEvent('app-update-changed', ready);

    await useAppUpdateStore.getState().load();

    expect(useAppUpdateStore.getState().appUpdate).toEqual(ready);
  });
});
