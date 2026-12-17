import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emitMockEvent, installTauriMocks } from '../test/tauri-mocks';

const window = vi.hoisted(() => ({
  isMinimized: vi.fn<() => Promise<boolean>>(),
  isVisible: vi.fn<() => Promise<boolean>>(),
  onResized: vi.fn<(handler: () => void) => Promise<() => void>>(),
  onFocusChanged: vi.fn<(handler: () => void) => Promise<() => void>>(),
}));

vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => window }));

import { useWindowVisibilityStore } from './window-visibility-store';

async function settle() {
  await new Promise((done) => setTimeout(done, 10));
}

describe('window visibility store', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useWindowVisibilityStore.setState({ hidden: false });
    installTauriMocks({});
    window.isMinimized.mockResolvedValue(false);
    window.isVisible.mockResolvedValue(true);
    window.onResized.mockResolvedValue(() => {});
    window.onFocusChanged.mockResolvedValue(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should read a window that starts out minimized as hidden', async () => {
    window.isMinimized.mockResolvedValue(true);

    await useWindowVisibilityStore.getState().subscribe();

    expect(useWindowVisibilityStore.getState().hidden).toBe(true);
  });

  it('should count a minimize reported by a resize as hidden, and the restore as visible', async () => {
    await useWindowVisibilityStore.getState().subscribe();

    window.isMinimized.mockResolvedValue(true);
    window.onResized.mock.calls[0][0]();
    await vi.waitFor(() => expect(useWindowVisibilityStore.getState().hidden).toBe(true));

    window.isMinimized.mockResolvedValue(false);
    window.onFocusChanged.mock.calls[0][0]();
    await vi.waitFor(() => expect(useWindowVisibilityStore.getState().hidden).toBe(false));
  });

  it('should count a window the app hid as hidden until the app shows it', async () => {
    await useWindowVisibilityStore.getState().subscribe();

    window.isVisible.mockResolvedValue(false);
    await emitMockEvent('window-visibility', { visible: false });
    await vi.waitFor(() => expect(useWindowVisibilityStore.getState().hidden).toBe(true));

    window.isVisible.mockResolvedValue(true);
    await emitMockEvent('window-visibility', { visible: true });
    await vi.waitFor(() => expect(useWindowVisibilityStore.getState().hidden).toBe(false));
  });

  it('should count a page the webview reports as hidden as hidden', async () => {
    await useWindowVisibilityStore.getState().subscribe();

    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();

    expect(useWindowVisibilityStore.getState().hidden).toBe(true);
  });

  it('should tell Rust the first reading and each change, once per change', async () => {
    const sent: boolean[] = [];
    installTauriMocks({ set_window_hidden: ({ hidden }) => void sent.push(hidden) });
    await useWindowVisibilityStore.getState().subscribe();

    window.isMinimized.mockResolvedValue(true);
    window.onResized.mock.calls[0][0]();
    await vi.waitFor(() => expect(useWindowVisibilityStore.getState().hidden).toBe(true));
    window.onFocusChanged.mock.calls[0][0]();
    await settle();
    window.isMinimized.mockResolvedValue(false);
    window.onResized.mock.calls[0][0]();
    await vi.waitFor(() => expect(useWindowVisibilityStore.getState().hidden).toBe(false));

    expect(sent).toEqual([false, true, false]);
  });

  it('should keep the newest answer when reads finish out of order', async () => {
    await useWindowVisibilityStore.getState().subscribe();
    let finishOld!: (value: boolean) => void;
    window.isMinimized.mockImplementationOnce(() => new Promise<boolean>((done) => (finishOld = done)));
    window.onResized.mock.calls[0][0]();
    window.isMinimized.mockResolvedValueOnce(true);
    window.onFocusChanged.mock.calls[0][0]();
    await vi.waitFor(() => expect(useWindowVisibilityStore.getState().hidden).toBe(true));

    finishOld(false);
    await settle();

    expect(useWindowVisibilityStore.getState().hidden).toBe(true);
  });
});
