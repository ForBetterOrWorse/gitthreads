import { describe, expect, it } from 'vitest';
import type { ConversationError } from '../../ipc/bindings/ConversationError';
import type { DeleteBranchFailure } from '../../ipc/bindings/DeleteBranchFailure';
import { formatTime } from '../app-shell/format-time';
import { describeDeleteBranchFailure, describeGithubError, type ActionId, type ErrorContext } from './github-errors';

const RESUME_AT = '2026-12-05T15:00:00Z';
const RETRY_AT = '2026-12-05T15:05:00Z';
const SUBJECT = { target: 'conversation', itemType: 'Issue' } as const;
const CONTEXT: ErrorContext = { authMethod: 'oauth', contentShown: false, savedCopy: false, autoRetryAt: null, retryAt: null, retriesUsedUp: false, canUseToken: true };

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

  const SAVED = { contentShown: true, savedCopy: true };
  const AUTOMATIC = { autoRetryAt: RETRY_AT, retryAt: RETRY_AT };
  const WAITING = { retryAt: RETRY_AT };
  const USED_UP = { retriesUsedUp: true };
  const TIME = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

  it.each<[string, ConversationError, Partial<ErrorContext>, ActionId | null, string, string | undefined]>([
    ['serverError, automatic retry scheduled', SERVER_ERROR, AUTOMATIC, null, 'GitHub had a problem. GitThreads will try again in a moment.', undefined],
    ['serverError, Try again waiting', SERVER_ERROR, WAITING, 'retry', `GitHub had a problem. You can try again at ${TIME(RETRY_AT)}.`, `You can try again at ${TIME(RETRY_AT)}.`],
    ['serverError, Try again ready', SERVER_ERROR, {}, 'retry', 'GitHub had a problem.', undefined],
    ['serverError, used up', SERVER_ERROR, USED_UP, 'openOnGithub', 'GitHub is still having problems.', undefined],
    ['serverError, saved copy, automatic retry scheduled', SERVER_ERROR, { ...SAVED, ...AUTOMATIC }, null, 'GitHub had a problem, so this may be out of date. GitThreads will try again in a moment.', undefined],
    ['serverError, saved copy, Try again waiting', SERVER_ERROR, { ...SAVED, ...WAITING }, 'retry', `GitHub had a problem, so this may be out of date. You can try again at ${TIME(RETRY_AT)}.`, `You can try again at ${TIME(RETRY_AT)}.`],
    ['serverError, saved copy, Try again ready', SERVER_ERROR, SAVED, 'retry', 'GitHub had a problem, so this may be out of date.', undefined],
    ['serverError, saved copy, used up', SERVER_ERROR, { ...SAVED, ...USED_UP }, 'openOnGithub', 'GitHub is still having problems, so this may be out of date.', undefined],
    ['rateLimited, automatic retry scheduled', RATE_LIMITED, AUTOMATIC, null, `GitHub's rate limit was reached. GitThreads will try again at ${TIME(RETRY_AT)}.`, undefined],
    ['rateLimited, Try again waiting', RATE_LIMITED, WAITING, 'retry', `GitHub's rate limit was reached. You can try again at ${TIME(RETRY_AT)}.`, `You can try again at ${TIME(RETRY_AT)}.`],
    ['rateLimited, Try again ready', RATE_LIMITED, {}, 'retry', "GitHub's rate limit was reached.", undefined],
    ['rateLimited, used up', RATE_LIMITED, USED_UP, 'openOnGithub', `GitHub's rate limit was reached. It resets at ${TIME(RESUME_AT)}.`, undefined],
    ['rateLimited, saved copy, Try again waiting', RATE_LIMITED, { ...SAVED, ...WAITING }, 'retry', `GitHub's rate limit was reached. You can try again at ${TIME(RETRY_AT)}. This may be out of date.`, `You can try again at ${TIME(RETRY_AT)}.`],
    ['rateLimited, saved copy, used up', RATE_LIMITED, { ...SAVED, ...USED_UP }, 'openOnGithub', `GitHub's rate limit was reached. It resets at ${TIME(RESUME_AT)}. This may be out of date.`, undefined],
    ['other, Try again ready', OTHER, {}, 'retry', 'GitHub returned an error.', undefined],
    ['other, used up', OTHER, USED_UP, 'openOnGithub', 'GitHub returned an error.', undefined],
    ['other, saved copy, Try again ready', OTHER, SAVED, 'retry', 'GitHub returned an error. This may be out of date.', undefined],
    ['other, saved copy, used up', OTHER, { ...SAVED, ...USED_UP }, 'openOnGithub', 'GitHub returned an error. This may be out of date.', undefined],
  ])('should give the action and wording for %s', (_name, error, context, expectedAction, description, unavailableReason) => {
    const entry = describeGithubError(error, SUBJECT, { ...CONTEXT, ...context });

    expect(entry).toMatchObject({ action: expectedAction, description });
    expect(entry?.unavailableReason).toBe(unavailableReason);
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
  const READY = { nextTryAt: null, usedUp: false };
  const USED_UP = { nextTryAt: null, usedUp: true };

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
    expect(describeDeleteBranchFailure(failure, READY)?.actions ?? null).toEqual(expected);
  });

  it.each<[string, ConversationError]>([
    ['offline', OFFLINE],
    ['rateLimited', RATE_LIMITED],
    ['serverError', SERVER_ERROR],
    ['other', OTHER],
  ])('should drop Delete branch once the presses are used up after %s', (_name, error) => {
    expect(describeDeleteBranchFailure(request(error), USED_UP)?.actions).toEqual(['viewPullRequest']);
  });

  it('should say when a server error wait ends, and stop promising a time once used up', () => {
    const nextTryAt = Date.parse('2026-06-01T12:00:15Z');
    const time = formatTime('2026-06-01T12:00:15Z');

    expect(describeDeleteBranchFailure(request(SERVER_ERROR), { nextTryAt, usedUp: false })?.description).toBe(`GitHub had a problem. You can delete the branch at ${time}.`);
    expect(describeDeleteBranchFailure(request(SERVER_ERROR), { nextTryAt: null, usedUp: true })?.description).toBe('GitHub had a problem.');
  });

  it('should show a refusal and GitHub denial as written', () => {
    expect(describeDeleteBranchFailure({ kind: 'refused', reason: 'Reason text.' }, READY)?.description).toBe('Reason text.');
    expect(describeDeleteBranchFailure({ kind: 'githubDenied', message: 'Denied text.' }, READY)?.description).toBe('Denied text.');
  });
});
