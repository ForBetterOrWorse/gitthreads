import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import type { AlertClicked } from './bindings/AlertClicked';
import type { AppUpdate } from './bindings/AppUpdate';
import type { DeleteBranchProgress } from './bindings/DeleteBranchProgress';
import type { DeviceSignInFailed } from './bindings/DeviceSignInFailed';
import type { InboxChanged } from './bindings/InboxChanged';
import type { NewsChanged } from './bindings/NewsChanged';
import type { QueueFailing } from './bindings/QueueFailing';
import type { RateLimitHold } from './bindings/RateLimitHold';
import type { Session } from './bindings/Session';
import type { SyncStatus } from './bindings/SyncStatus';
import type { WindowVisibility } from './bindings/WindowVisibility';

export type EventTable = {
  'inbox-changed': InboxChanged;
  'queue-failing': QueueFailing;
  'news-changed': NewsChanged;
  'github-status-changed': null;
  'delete-branches-progress': DeleteBranchProgress;
  'alert-clicked': AlertClicked;
  'sync-status': SyncStatus;
  'rate-limit-hold': RateLimitHold;
  'session-changed': Session;
  'device-sign-in-failed': DeviceSignInFailed;
  'app-update-changed': AppUpdate;
  'window-visibility': WindowVisibility;
  'read-project-changes-changed': null;
  'webview-replace-requested': null;
};

export type EventName = keyof EventTable;

function subscribe<N extends EventName>(name: N, callback: (payload: EventTable[N]) => void): Promise<UnlistenFn> {
  return listen<EventTable[N]>(name, (event) => callback(event.payload));
}

export function onInboxChanged(callback: (payload: InboxChanged) => void): Promise<UnlistenFn> {
  return subscribe('inbox-changed', callback);
}

export function onNewsChanged(callback: (payload: NewsChanged) => void): Promise<UnlistenFn> {
  return subscribe('news-changed', callback);
}

export function onGithubStatusChanged(callback: () => void): Promise<UnlistenFn> {
  return subscribe('github-status-changed', () => callback());
}

export function onQueueFailing(callback: (payload: QueueFailing) => void): Promise<UnlistenFn> {
  return subscribe('queue-failing', callback);
}

export function onDeleteBranchesProgress(callback: (payload: DeleteBranchProgress) => void): Promise<UnlistenFn> {
  return subscribe('delete-branches-progress', callback);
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

/** The Read project changes setting or its scope status changed. Read it again with `getReadProjectChanges`. */
export function onReadProjectChangesChanged(callback: () => void): Promise<UnlistenFn> {
  return subscribe('read-project-changes-changed', () => callback());
}

/** The app asks to replace this page with a new one. Sent to one webview, so it is heard only on this page's own webview. */
export function onReplaceRequested(callback: () => void): Promise<UnlistenFn> {
  const name: EventName = 'webview-replace-requested';
  return getCurrentWebview().listen(name, () => callback());
}
