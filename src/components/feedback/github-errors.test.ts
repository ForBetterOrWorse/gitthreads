import { describe, expect, it } from 'vitest';
import type { ConversationError } from '../../ipc/bindings/ConversationError';
import type { DeleteBranchFailure } from '../../ipc/bindings/DeleteBranchFailure';
import { describeDeleteBranchFailure, describeGithubError, type ActionId, type ErrorContext } from './github-errors';

const RESUME_AT = '2026-12-05T15:00:00Z';
const RETRY_AT = '2026-12-05T15:05:00Z';
const SUBJECT = { target: 'conversation', itemType: 'Issue' } as const;
const CONTEXT: ErrorContext = { authMethod: 'oauth', savedCopy: false, autoRetryAt: null, canUseToken: true };

const OFFLINE: ConversationError = { kind: 'offline' };
const NOT_FOUND: ConversationError = { kind: 'notFound' };
const FORBIDDEN: ConversationError = { kind: 'forbidden' };
const RATE_LIMITED: ConversationError = { kind: 'rateLimited', resumeAt: RESUME_AT };
const RESTRICTED: ConversationError = { kind: 'restricted', org: 'acme' };
const OTHER: ConversationError = { kind: 'other', message: 'GitHub returned an error.' };

function actions(error: ConversationError, context: Partial<ErrorContext> = {}): ActionId[] | null {
  return describeGithubError(error, SUBJECT, { ...CONTEXT, ...context })?.actions ?? null;
}

describe('describeGithubError', () => {
  it.each<[string, ConversationError, Partial<ErrorContext>, ActionId[] | null]>([
    ['offline, no content', OFFLINE, {}, []],
    ['offline, saved copy', OFFLINE, { savedCopy: true }, null],
    ['rateLimited, retry scheduled', RATE_LIMITED, { autoRetryAt: RETRY_AT }, []],
    ['rateLimited, retries used up', RATE_LIMITED, {}, ['openOnGithub']],
    ['rateLimited, saved copy, retries used up', RATE_LIMITED, { savedCopy: true }, ['openOnGithub']],
    ['other', OTHER, {}, ['retry', 'openOnGithub']],
    ['other, saved copy', OTHER, { savedCopy: true }, ['retry', 'openOnGithub']],
    ['forbidden', FORBIDDEN, {}, ['openOnGithub']],
    ['forbidden, saved copy', FORBIDDEN, { savedCopy: true }, ['openOnGithub']],
    ['notFound', NOT_FOUND, {}, ['openOnGithub']],
    ['notFound, saved copy', NOT_FOUND, { savedCopy: true }, ['openOnGithub']],
    ['restricted, token panel available', RESTRICTED, {}, ['useToken']],
    ['restricted, no token panel', RESTRICTED, { canUseToken: false }, ['openOnGithub']],
    ['gone', { kind: 'gone' }, {}, null],
    ['gone, saved copy', { kind: 'gone' }, { savedCopy: true }, null],
    ['sessionEnded', { kind: 'sessionEnded' }, {}, null],
    ['sessionEnded, saved copy', { kind: 'sessionEnded' }, { savedCopy: true }, null],
  ])('should give the actions for %s', (_name, error, context, expected) => {
    expect(actions(error, context)).toEqual(expected);
  });

  it('should never offer Try again while rate limited', () => {
    for (const autoRetryAt of [null, RETRY_AT]) {
      expect(actions(RATE_LIMITED, { autoRetryAt })).not.toContain('retry');
    }
  });

  it('should name the token step only for a token sign-in', () => {
    const description = (authMethod: ErrorContext['authMethod']) => String(describeGithubError(FORBIDDEN, SUBJECT, { ...CONTEXT, authMethod })?.description);
    expect(description('pat')).toContain('token');
    expect(description('oauth')).not.toContain('token');
    expect(description(null)).not.toContain('token');
  });
});

describe('describeDeleteBranchFailure', () => {
  const request = (error: ConversationError): DeleteBranchFailure => ({ kind: 'request', error });

  it.each<[string, DeleteBranchFailure, string[] | null]>([
    ['refused', { kind: 'refused', reason: 'The pull request is not merged.' }, ['viewPullRequest']],
    ['githubDenied', { kind: 'githubDenied', message: 'Cannot delete a protected branch.' }, ['viewPullRequest']],
    ['offline', request(OFFLINE), ['viewPullRequest', 'deleteAgain']],
    ['rateLimited', request(RATE_LIMITED), ['viewPullRequest', 'deleteAgain']],
    ['other', request(OTHER), ['viewPullRequest', 'deleteAgain']],
    ['gone', request({ kind: 'gone' }), null],
    ['sessionEnded', request({ kind: 'sessionEnded' }), null],
  ])('should give the actions for %s', (_name, failure, expected) => {
    expect(describeDeleteBranchFailure(failure)?.actions ?? null).toEqual(expected);
  });

  it('should show a refusal and GitHub denial as written', () => {
    expect(describeDeleteBranchFailure({ kind: 'refused', reason: 'Reason text.' })?.description).toBe('Reason text.');
    expect(describeDeleteBranchFailure({ kind: 'githubDenied', message: 'Denied text.' })?.description).toBe('Denied text.');
  });
});
