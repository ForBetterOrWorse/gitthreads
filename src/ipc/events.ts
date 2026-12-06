import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import type { ActionsFailed } from './bindings/ActionsFailed';
import type { AlertClicked } from './bindings/AlertClicked';
import type { AppUpdate } from './bindings/AppUpdate';
import type { DeviceSignInFailed } from './bindings/DeviceSignInFailed';
import type { InboxChanged } from './bindings/InboxChanged';
import type { RateLimitHold } from './bindings/RateLimitHold';
import type { Session } from './bindings/Session';
import type { SyncStatus } from './bindings/SyncStatus';
import type { WindowVisibility } from './bindings/WindowVisibility';

export type EventTable = {
  'inbox-changed': InboxChanged;
  'actions-failed': ActionsFailed;
  'alert-clicked': AlertClicked;
  'sync-status': SyncStatus;
  'rate-limit-hold': RateLimitHold;
  'session-changed': Session;
  'device-sign-in-failed': DeviceSignInFailed;
  'app-update-changed': AppUpdate;
  'window-visibility': WindowVisibility;
};

export type EventName = keyof EventTable;

function subscribe<N extends EventName>(name: N, callback: (payload: EventTable[N]) => void): Promise<UnlistenFn> {
  return listen<EventTable[N]>(name, (event) => callback(event.payload));
}

export function onInboxChanged(callback: (payload: InboxChanged) => void): Promise<UnlistenFn> {
  return subscribe('inbox-changed', callback);
}

export function onActionsFailed(callback: (payload: ActionsFailed) => void): Promise<UnlistenFn> {
  return subscribe('actions-failed', callback);
}

export function onAlertClicked(callback: (payload: AlertClicked) => void): Promise<UnlistenFn> {
  return subscribe('alert-clicked', callback);
}

export function onSyncStatus(callback: (payload: SyncStatus) => void): Promise<UnlistenFn> {
  return subscribe('sync-status', callback);
}

export function onRateLimitHold(callback: (payload: RateLimitHold) => void): Promise<UnlistenFn> {
  return subscribe('rate-limit-hold', callback);
}

export function onSessionChanged(callback: (payload: Session) => void): Promise<UnlistenFn> {
  return subscribe('session-changed', callback);
}

export function onDeviceSignInFailed(callback: (payload: DeviceSignInFailed) => void): Promise<UnlistenFn> {
  return subscribe('device-sign-in-failed', callback);
}

export function onAppUpdateChanged(callback: (payload: AppUpdate) => void): Promise<UnlistenFn> {
  return subscribe('app-update-changed', callback);
}

export function onWindowVisibility(callback: (payload: WindowVisibility) => void): Promise<UnlistenFn> {
  return subscribe('window-visibility', callback);
}
