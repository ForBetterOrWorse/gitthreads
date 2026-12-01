import type { SignOutError } from '../../ipc/bindings/SignOutError';

/** Shown when plain sign-out fails. The same text goes to screen readers when it appears. */
export function signOutErrorText(error: SignOutError): string {
  return error.kind === 'credentialAccess' ? "Couldn't sign out. Allow access when your computer asks, so GitThreads can remove your saved sign-in." : "Couldn't sign out.";
}
