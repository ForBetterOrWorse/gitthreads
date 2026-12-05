import type { AuthMethod } from '../../ipc/bindings/AuthMethod';
import type { ConversationError } from '../../ipc/bindings/ConversationError';
import { formatTime } from '../app-shell/format-time';
import { restrictedReason } from '../feedback/github-errors';

export const CHECKS_FAILED_TITLE = "Couldn't load PR checks.";

export type ChecksFailure = {
  variant: 'critical' | 'warning' | 'info';
  description: string;
  /** Errors that pass on a new request offer Try again, lasting ones send the reader to GitHub, and offline waits for the app to reconnect. */
  action: 'retry' | 'openOnGithub' | 'none';
};

/** A token's scopes are checked only at sign-in and a classic token's scopes can be edited on GitHub later, so a token user hears both causes. */
function forbiddenReason(authMethod: AuthMethod | null): string {
  const tokenStep = authMethod === 'pat' ? 'Check that your token can read this repository, or ask' : 'Ask';
  return `GitHub denied access to them. ${tokenStep} an owner of the repository or its organization for access.`;
}

/** `null` when the section shows no message: a session that ended is answered by the sign-in screen. */
export function describeChecksFailure(error: ConversationError, authMethod: AuthMethod | null): ChecksFailure | null {
  switch (error.kind) {
    case 'offline':
      return { variant: 'info', description: "They'll load when you're back online.", action: 'none' };
    case 'rateLimited':
      return { variant: 'critical', description: `GitHub's rate limit resets at ${formatTime(error.resumeAt)}.`, action: 'retry' };
    case 'forbidden':
      return { variant: 'critical', description: forbiddenReason(authMethod), action: 'openOnGithub' };
    case 'restricted':
      return { variant: 'warning', description: restrictedReason(error.org), action: 'openOnGithub' };
    case 'notFound':
      return { variant: 'critical', description: 'The pull request may have been deleted, or you lost access to it.', action: 'openOnGithub' };
    case 'sessionEnded':
      return null;
    case 'gone':
      return { variant: 'critical', description: 'Something went wrong.', action: 'retry' };
    case 'other':
      return { variant: 'critical', description: error.message, action: 'retry' };
  }
}
