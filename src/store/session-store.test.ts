import { beforeEach, describe, expect, it } from 'vitest';
import type { Session } from '../ipc/bindings/Session';
import { emitMockEvent, installTauriMocks } from '../test/tauri-mocks';
import { useSessionStore } from './session-store';
import { NO_EXPIRY_DISMISSED_KEY } from './storage-keys';

const signedOut: Session = { status: 'signedOut', account: null, authMethod: null, tokenExpiresAt: null, mockMode: true };
const signedIn: Session = { ...signedOut, status: 'signedIn' };

describe('session store', () => {
  beforeEach(() => {
    useSessionStore.setState({ session: null, signOutError: null });
  });

  it('should rethrow the sign-in error and keep the session', async () => {
    installTauriMocks({
      sign_in: () => {
        throw { kind: 'invalid' };
      },
    });

    await expect(useSessionStore.getState().signIn('bad')).rejects.toEqual({ kind: 'invalid' });
    expect(useSessionStore.getState().session).toBeNull();
  });

  it('should never keep the token in state', async () => {
    installTauriMocks({ sign_in: () => signedIn });

    await useSessionStore.getState().signIn('ghp_mock_secret');

    expect(JSON.stringify(useSessionStore.getState().session)).not.toContain('ghp_mock_secret');
  });

  it('should follow session-changed events until unsubscribed', async () => {
    installTauriMocks({});
    const unlisten = await useSessionStore.getState().subscribe();

    await emitMockEvent('session-changed', signedIn);
    expect(useSessionStore.getState().session).toEqual(signedIn);

    unlisten();
    await emitMockEvent('session-changed', signedOut);
    expect(useSessionStore.getState().session).toEqual(signedIn);
  });

  it('should clear the no-expiry dismissal before the sign-out command runs', async () => {
    localStorage.setItem(NO_EXPIRY_DISMISSED_KEY, '1');
    let dismissalDuringCommand: string | null = 'unset';
    installTauriMocks({
      sign_out: () => {
        dismissalDuringCommand = localStorage.getItem(NO_EXPIRY_DISMISSED_KEY);
      },
    });

    await useSessionStore.getState().signOut();

    expect(dismissalDuringCommand).toBeNull();
    expect(localStorage.getItem(NO_EXPIRY_DISMISSED_KEY)).toBeNull();
  });

  it('should keep the no-expiry dismissal and hold the error when sign out fails', async () => {
    localStorage.setItem(NO_EXPIRY_DISMISSED_KEY, '1');
    installTauriMocks({
      sign_out: () => {
        throw { kind: 'credentialAccess' };
      },
    });

    await useSessionStore.getState().signOut();

    expect(localStorage.getItem(NO_EXPIRY_DISMISSED_KEY)).toBe('1');
    expect(useSessionStore.getState().signOutError).toEqual({ kind: 'credentialAccess' });
  });

  it('should hold an other error when sign out rejects with something unexpected', async () => {
    installTauriMocks({
      sign_out: () => {
        throw 'boom';
      },
    });

    await useSessionStore.getState().signOut();

    expect(useSessionStore.getState().signOutError).toEqual({ kind: 'other' });
  });

  it('should keep the sign-out error while a retry runs', async () => {
    const failure = { kind: 'credentialAccess' } as const;
    useSessionStore.setState({ signOutError: failure });
    let finish: () => void = () => undefined;
    installTauriMocks({ sign_out: () => new Promise<void>((resolve) => (finish = resolve)) });

    const retry = useSessionStore.getState().signOut();

    expect(useSessionStore.getState().signOutError).toBe(failure);
    finish();
    await retry;
    expect(useSessionStore.getState().signOutError).toBeNull();
  });

  it('should hold a new error object for each failure', async () => {
    installTauriMocks({
      sign_out: () => {
        throw { kind: 'credentialAccess' };
      },
    });

    await useSessionStore.getState().signOut();
    const first = useSessionStore.getState().signOutError;
    await useSessionStore.getState().signOut();

    expect(useSessionStore.getState().signOutError).toEqual(first);
    expect(useSessionStore.getState().signOutError).not.toBe(first);
  });

  it('should clear the sign-out error when the session changes', async () => {
    useSessionStore.setState({ signOutError: { kind: 'other' } });
    installTauriMocks({});
    await useSessionStore.getState().subscribe();

    await emitMockEvent('session-changed', signedOut);

    expect(useSessionStore.getState().signOutError).toBeNull();
  });
});
