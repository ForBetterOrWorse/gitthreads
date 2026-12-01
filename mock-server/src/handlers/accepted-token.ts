import { type AccountName, isAccountName } from '../accounts';
import type { MockState } from '../mock-state';

/** A token names its account in its last `_` segment, as in `ghp_mainuser` or `gho_3_otheruser`. Anything else names no account. */
export function accountOfToken(token: string): AccountName | null {
  const name = token.slice(token.lastIndexOf('_') + 1);
  return isAccountName(name) ? name : null;
}

/** The token without its account segment, such as `ghp_no_expiry` for `ghp_no_expiry_mainuser`. */
export function tokenKind(token: string): string {
  return token.slice(0, token.lastIndexOf('_'));
}

/** The mock server knows classic (`ghp_*`), fine-grained (`github_pat_*`), and OAuth (`gho_*`) tokens. Anything else is refused like GitHub refuses an unknown token. */
function hasKnownPrefix(token: string): boolean {
  return token.startsWith('ghp_') || token.startsWith('github_pat_') || token.startsWith('gho_');
}

/**
 * The account a request signs in as, or null when the token is refused: an unknown prefix, no account
 * segment, or an issued token that has expired or been rotated out.
 */
export function authenticate(state: Pick<MockState, 'oauth' | 'now'>, token: string): AccountName | null {
  const account = accountOfToken(token);
  if (account === null || !hasKnownPrefix(token)) {
    return null;
  }
  const expiresAt = state.oauth.accessTokens.get(token);
  return expiresAt === undefined || expiresAt > state.now().getTime() ? account : null;
}
