import { beforeEach, describe, expect, it, vi } from 'vitest';

const window = vi.hoisted(() => ({
  isFocused: vi.fn<() => Promise<boolean>>(),
  onFocusChanged: vi.fn<(handler: (event: { payload: boolean }) => void) => Promise<() => void>>(),
}));

vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => window }));

import { useWindowFocusStore } from './window-focus-store';

describe('window focus store', () => {
  beforeEach(() => {
    useWindowFocusStore.setState({ focused: false });
    window.onFocusChanged.mockResolvedValue(() => {});
  });

  it('should read the current focus', async () => {
    window.isFocused.mockResolvedValue(true);

    await useWindowFocusStore.getState().subscribe();

    expect(useWindowFocusStore.getState().focused).toBe(true);
  });

  it('should follow focus changes', async () => {
    window.isFocused.mockResolvedValue(true);
    await useWindowFocusStore.getState().subscribe();

    window.onFocusChanged.mock.calls[0][0]({ payload: false });

    expect(useWindowFocusStore.getState().focused).toBe(false);
  });

  it('should keep a change that arrives before the read resolves', async () => {
    window.isFocused.mockImplementation(async () => {
      window.onFocusChanged.mock.calls[window.onFocusChanged.mock.calls.length - 1][0]({ payload: false });
      return true;
    });

    await useWindowFocusStore.getState().subscribe();

    expect(useWindowFocusStore.getState().focused).toBe(false);
  });
});
