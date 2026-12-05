import '@testing-library/jest-dom/vitest';
import { clearMocks } from '@tauri-apps/api/mocks';
import { arch, platform, version } from '@tauri-apps/plugin-os';
import { afterEach, vi } from 'vitest';
import { resetRetryBudgets } from '../hooks/retry-budget';

// The real module reads a global that the Rust plugin injects into the webview. A test picks
// another platform with `vi.mocked(platform).mockReturnValue(...)`.
vi.mock('@tauri-apps/plugin-os', () => ({ platform: vi.fn(), version: vi.fn(), arch: vi.fn() }));

afterEach(() => {
  clearMocks();
  // The retry budgets outlive a component on purpose, so each test starts with none.
  resetRetryBudgets();
  vi.mocked(platform).mockReturnValue('linux');
  vi.mocked(version).mockReturnValue('6.8.0');
  vi.mocked(arch).mockReturnValue('x86_64');
});
vi.mocked(platform).mockReturnValue('linux');
vi.mocked(version).mockReturnValue('6.8.0');
vi.mocked(arch).mockReturnValue('x86_64');

Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }),
});

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

window.ResizeObserver = ResizeObserverStub;

// jsdom lacks scrollIntoView, which Primer's TreeView calls when focus moves.
Element.prototype.scrollIntoView = () => {};
