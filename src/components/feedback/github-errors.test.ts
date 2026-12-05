import { describe, expect, it } from 'vitest';
import type { ConversationError } from '../../ipc/bindings/ConversationError';
import type { DeleteBranchFailure } from '../../ipc/bindings/DeleteBranchFailure';
import { describeDeleteBranchFailure, describeGithubError, type ActionId, type ErrorContext } from './github-errors';

const RESUME_AT = '2026-12-05T15:00:00Z';
const RETRY_AT = '2026-12-05T15:05:00Z';
const SUBJECT = { target: 'conversation', itemType: 'Issue' } as const;
const CONTEXT: ErrorContext = { authMethod: 'oauth', contentShown: false, savedCopy: false, autoRetryAt: null, canUseToken: true };

const OFFLINE: ConversationError = { kind: 'offline' };
const NOT_FOUND: ConversationError = { kind: 'notFound' };
const FORBIDDEN: ConversationError = { kind: 'forbidden' };
const RATE_LIMITED: ConversationError = { kind: 'rateLimited', resumeAt: RESUME_AT };
const RESTRICTED: ConversationError = { kind: 'restricted', org: 'acme' };
const SERVER_ERROR: ConversationError = { kind: 'serverError' };
const OTHER: ConversationError = { kind: 'other', message: 'GitHub returned an error.' };

/** `undefined` when the catalog shows no message at all, and `null` when the message has no action. */
function action(error: ConversationError, context: Partial<ErrorContext> = {}): ActionId | null | undefined {
  return describeGithubError(error, SUBJECT, { ...CONTEXT, ...context })?.action;
}

describe('describeGithubError', () => {
  it.each<[string, ConversationError, Partial<ErrorContext>, ActionId | null | undefined]>([
    ['offline, no content', OFFLINE, {}, null],
    ['offline, saved copy', OFFLINE, { contentShown: true, savedCopy: true }, undefined],
    ['rateLimited, retry scheduled', RATE_LIMITED, { autoRetryAt: RETRY_AT }, null],
    ['rateLimited, retries used up', RATE_LIMITED, {}, 'openOnGithub'],
    ['rateLimited, saved copy, retries used up', RATE_LIMITED, { contentShown: true, savedCopy: true }, 'openOnGithub'],
    ['serverError, retry scheduled', SERVER_ERROR, { autoRetryAt: RETRY_AT }, null],
    ['serverError, saved copy, retry scheduled', SERVER_ERROR, { contentShown: true, savedCopy: true, autoRetryAt: RETRY_AT }, null],
    ['serverError, retries used up', SERVER_ERROR, {}, 'retry'],
    ['serverError, saved copy, retries used up', SERVER_ERROR, { contentShown: true, savedCopy: true }, 'retry'],
    ['other', OTHER, {}, 'retry'],
    ['other, saved copy', OTHER, { contentShown: true, savedCopy: true }, 'retry'],
    ['forbidden', FORBIDDEN, {}, 'openOnGithub'],
    ['forbidden, saved copy', FORBIDDEN, { contentShown: true, savedCopy: true }, 'openOnGithub'],
    ['notFound', NOT_FOUND, {}, 'openOnGithub'],
    ['notFound, saved copy', NOT_FOUND, { contentShown: true, savedCopy: true }, 'openOnGithub'],
    ['restricted, token panel available', RESTRICTED, {}, 'useToken'],
    ['restricted, no token panel', RESTRICTED, { canUseToken: false }, 'openOnGithub'],
    ['gone', { kind: 'gone' }, {}, undefined],
    ['gone, saved copy', { kind: 'gone' }, { contentShown: true, savedCopy: true }, undefined],
    ['sessionEnded', { kind: 'sessionEnded' }, {}, undefined],
    ['sessionEnded, saved copy', { kind: 'sessionEnded' }, { contentShown: true, savedCopy: true }, undefined],
  ])('should give the action for %s', (_name, error, context, expected) => {
    expect(action(error, context)).toBe(expected);
  });

  it('should never offer Try again for a rate limit, which fails until GitHub resets it', () => {
    for (const autoRetryAt of [null, RETRY_AT]) {
      expect(action(RATE_LIMITED, { autoRetryAt })).not.toBe('retry');
    }
  });

  it.each<[string, Partial<ErrorContext>, string]>([
    ['nothing shown, retry scheduled', { autoRetryAt: RETRY_AT }, 'GitHub had a problem. GitThreads will try again in a moment.'],
    ['nothing shown, retries used up', {}, 'GitHub had a problem.'],
    ['a saved copy shown, retry scheduled', { contentShown: true, savedCopy: true, autoRetryAt: RETRY_AT }, 'GitHub had a problem, so this may be out of date. GitThreads will try again in a moment.'],
    ['a saved copy shown, retries used up', { contentShown: true, savedCopy: true }, 'GitHub had a problem, so this may be out of date.'],
  ])('should word a server error with %s', (_name, context, description) => {
    expect(describeGithubError(SERVER_ERROR, SUBJECT, { ...CONTEXT, ...context })?.description).toBe(description);
  });

  it.each<[string, Partial<ErrorContext>, string, string]>([
    ['nothing shown', {}, "Couldn't load this conversation.", "acme hasn't approved GitThreads. Ask an owner of the organization to approve it."],
    ['a confirmed copy shown', { contentShown: true }, "acme hasn't approved GitThreads.", 'Ask an owner of the organization to approve it.'],
    ['a saved copy shown', { contentShown: true, savedCopy: true }, "acme hasn't approved GitThreads.", 'Ask an owner of the organization to approve it. This may be out of date.'],
  ])('should word a restricted error with %s', (_name, context, title, description) => {
    expect(describeGithubError(RESTRICTED, SUBJECT, { ...CONTEXT, ...context })).toMatchObject({ title, description });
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
    ['serverError', request(SERVER_ERROR), ['viewPullRequest', 'deleteAgain']],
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
