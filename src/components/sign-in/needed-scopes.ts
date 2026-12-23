const NEEDED_SCOPES = ['notifications', 'read:org', 'repo'];
const PROJECT_SCOPE = 'read:project';

/** The token scopes to keep. `keepProjectScope` is whether the Read project changes setting is on. */
export function neededScopes(keepProjectScope: boolean): string[] {
  return keepProjectScope ? [...NEEDED_SCOPES, PROJECT_SCOPE] : NEEDED_SCOPES;
}
