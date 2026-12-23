import { neededScopes } from './needed-scopes';

/** GitHub's new-token page with the scopes to keep already selected. */
export function newTokenUrl(keepProjectScope: boolean): string {
  return `https://github.com/settings/tokens/new?scopes=${neededScopes(keepProjectScope).join(',')}&description=GitThreads`;
}
