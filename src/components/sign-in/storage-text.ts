import type { StorageCause } from '../../ipc/bindings/StorageCause';

export function storageText(cause: StorageCause): string {
  switch (cause) {
    case 'diskFull':
      return "Couldn't save the session because your disk is full.";
    case 'credentialStore':
      return "Couldn't save the session to your computer's storage. Unlock it, or allow access if it asks.";
    case 'other':
      return "Couldn't save the session on this computer. Try again later.";
  }
}
