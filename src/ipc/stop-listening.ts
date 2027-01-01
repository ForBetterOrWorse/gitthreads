import type { UnlistenFn } from '@tauri-apps/api/event';

/**
 * Stops a listener, including one that is still starting. A failed start is left unhandled on purpose, so it reaches the
 * page's `unhandledrejection` handler and is reported.
 */
export function stopListening(starting: Promise<UnlistenFn>): void {
  void starting.then((stop) => stop());
}
