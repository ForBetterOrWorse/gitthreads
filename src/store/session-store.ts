import type { UnlistenFn } from '@tauri-apps/api/event';
import { create } from 'zustand';
import type { Session } from '../ipc/bindings/Session';
import type { SignOutError } from '../ipc/bindings/SignOutError';
import type { TokenCheck } from '../ipc/bindings/TokenCheck';
import { eraseAccountData, getSession, isSignOutError, signIn, signOut, validateToken } from '../ipc/commands';
import { onSessionChanged } from '../ipc/events';
import { NO_EXPIRY_DISMISSED_KEY } from './storage-keys';

type SessionState = {
  session: Session | null;
  load: () => Promise<void>;
  /** Rejects with a `SignInError`. */
  signIn: (token: string) => Promise<void>;
  /** Rejects with a `SignInError`. */
  validateToken: (token: string) => Promise<TokenCheck>;
  /**
   * Why the last `signOut` failed. It stays while a retry runs, so the failure banner and its Try
   * again button keep focus, and clears when a sign-out succeeds or the session changes. Each
   * failure is a new object, so a repeated failure is announced again.
   */
  signOutError: SignOutError | null;
  /** Resolves when it fails too; the reason is in `signOutError`. */
  signOut: () => Promise<void>;
  /** Rejects with a `SignOutError`. On success this page is replaced before it resolves. */
  eraseAccountData: () => Promise<void>;
  subscribe: () => Promise<UnlistenFn>;
};

/** Removes the dismissal and returns its value, or `null` when it was not set or storage is unavailable. */
function takeNoExpiryDismissal(): string | null {
  try {
    const value = localStorage.getItem(NO_EXPIRY_DISMISSED_KEY);
    localStorage.removeItem(NO_EXPIRY_DISMISSED_KEY);
    return value;
  } catch {
    return null;
  }
}

function restoreNoExpiryDismissal(value: string | null): void {
  if (value === null) {
    return;
  }
  try {
    localStorage.setItem(NO_EXPIRY_DISMISSED_KEY, value);
  } catch {
    // Storage is unavailable, so the banner shows again.
  }
}

export const useSessionStore = create<SessionState>()((set) => ({
  session: null,
  load: async () => {
    set({ session: await getSession() });
  },
  signIn: async (token) => {
    set({ session: await signIn(token) });
  },
  validateToken: (token) => validateToken(token),
  signOutError: null,
  signOut: async () => {
    // The dismissal belongs to the token being signed out. It is cleared before the command runs, because a
    // successful sign-out replaces this page (the sign-in screen has its own webview store) before the command
    // resolves, and put back when the sign-out fails.
    const dismissal = takeNoExpiryDismissal();
    try {
      await signOut();
    } catch (error) {
      restoreNoExpiryDismissal(dismissal);
      set({ signOutError: isSignOutError(error) ? { ...error } : { kind: 'other' } });
      return;
    }
    set({ signOutError: null });
  },
  eraseAccountData: () => eraseAccountData(),
  subscribe: () => onSessionChanged((session) => set({ session, signOutError: null })),
}));
