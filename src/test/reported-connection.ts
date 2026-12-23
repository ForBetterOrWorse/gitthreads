/**
 * Sets what `navigator.onLine` reports, which jsdom leaves at true. Fires no event, so a test that changes the report under a
 * mounted screen dispatches `online` or `offline` itself. The setup file restores the report after each test.
 */
export function setReportedOnline(online: boolean): void {
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online });
}

/** Also ends the wait that follows an `online` event, which would otherwise reach into the next test. */
export function restoreReportedOnline(): void {
  window.dispatchEvent(new Event('offline'));
  Reflect.deleteProperty(navigator, 'onLine');
}
