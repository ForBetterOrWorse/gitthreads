import '@testing-library/jest-dom/vitest';
import { clearMocks } from '@tauri-apps/api/mocks';
import { arch, platform, version } from '@tauri-apps/plugin-os';
import { afterEach, vi } from 'vitest';
import { resetRetryBudgets } from '../hooks/retry-budget';
import { restoreReportedOnline } from './reported-connection';

// The real module reads a global that the Rust plugin injects into the webview. A test picks
// another platform with `vi.mocked(platform).mockReturnValue(...)`.
vi.mock('@tauri-apps/plugin-os', () => ({ platform: vi.fn(), version: vi.fn(), arch: vi.fn() }));

afterEach(() => {
  clearMocks();
  restoreReportedOnline();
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

// jsdom has no Popover API, so Primer's tooltips would load a polyfill. When a button's tooltip closes
// on blur, the polyfill refocuses that button, which undoes a script's move of focus elsewhere. Real
// webviews hide a tooltip without touching focus, so the stubs keep tests matching what users get.
Object.defineProperties(HTMLElement.prototype, {
  popover: { configurable: true, writable: true, value: null },
  showPopover: { configurable: true, writable: true, value: () => {} },
  hidePopover: { configurable: true, writable: true, value: () => {} },
  togglePopover: { configurable: true, writable: true, value: () => false },
});
