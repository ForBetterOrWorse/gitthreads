import { useSyncExternalStore } from 'react';

/**
 * Why a sync that is offline can't reach GitHub, going by what the computer reports. It picks wording only: whether the app is offline
 * comes from the sync state. A report of no connection is reliable, while a report of a connection says only that the computer is on
 * some network.
 */
export type OfflineCause = 'noInternet' | 'githubUnreachable';

/**
 * How long a regained connection still counts as no internet. The app syncs as soon as the connection returns, which usually ends the
 * outage, so without the wait every return would flash "Can't reach GitHub" first. It matches `CONNECT_TIMEOUT` in Rust, the longest
 * that sync waits for a connection to open.
 */
export const RECONNECT_WAIT_MS = 10_000;

const listeners = new Set<() => void>();
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

function endReconnectWait(): void {
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function notify(): void {
  listeners.forEach((listener) => listener());
}

window.addEventListener('online', () => {
  endReconnectWait();
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    notify();
  }, RECONNECT_WAIT_MS);
  notify();
});
window.addEventListener('offline', () => {
  endReconnectWait();
  notify();
});

/** The cause at the moment of the call, for code outside React. */
export function readOfflineCause(): OfflineCause {
  return navigator.onLine && reconnectTimer === null ? 'githubUnreachable' : 'noInternet';
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

/** The cause, rendering again when it changes. */
export function useOfflineCause(): OfflineCause {
  return useSyncExternalStore(subscribe, readOfflineCause);
}
