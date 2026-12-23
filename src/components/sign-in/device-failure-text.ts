import type { DeviceSignInFailure } from '../../ipc/bindings/DeviceSignInFailure';
import { READ_PROJECT_CHANGES_FAILED, type SignInProblem, type SignInPurpose } from '../feedback/github-errors';
import { otherAccountText } from './other-account-banner';
import { storageText } from './storage-text';

/** The endings a device flow's own screen words. Offline, a rate limit, and a server error are worded by the caller. */
export type PanelFailure = Exclude<DeviceSignInFailure, SignInProblem>;

export function failureText(failure: PanelFailure, purpose: Exclude<SignInPurpose, 'replaceToken'> = 'signIn'): string {
  switch (failure.kind) {
    case 'denied':
      return purpose === 'readProjectChanges' ? "Couldn't turn on Read project changes because the request was declined. Try again, then approve it on GitHub." : 'Sign-in failed. Try again.';
    case 'expired':
      return "You didn't approve in time. Try again.";
    case 'disabled':
      return 'Sign in with GitHub is currently unavailable. Check back later.';
    case 'storage':
      return storageText(failure.cause);
    case 'otherAccount':
      return otherAccountText(failure.signedIn, failure.attempted);
    case 'scopeMismatch':
      return purpose === 'readProjectChanges'
        ? "Couldn't turn on Read project changes because GitHub gave GitThreads different permissions than it asked for. On GitHub, go to Settings > Applications > Authorized OAuth Apps and revoke GitThreads. Then sign in to GitThreads again and turn on this setting."
        : "Can't sign in because GitHub gave GitThreads different permissions than it asked for. On GitHub, go to Settings > Applications > Authorized OAuth Apps, revoke GitThreads, then sign in again.";
    case 'other':
      return purpose === 'readProjectChanges' ? READ_PROJECT_CHANGES_FAILED : 'Something went wrong while signing in with GitHub. Try again later.';
  }
}
