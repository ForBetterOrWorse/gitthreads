import { describe, expect, it } from 'vitest';
import type { ConversationError } from '../../ipc/bindings/ConversationError';
import type { DeleteBranchFailure } from '../../ipc/bindings/DeleteBranchFailure';
import { formatTime } from '../app-shell/format-time';
import type { QueueFailing } from '../../ipc/bindings/QueueFailing';
import { describeNewsLoadFailure, describeDeleteBranchFailure, describeGithubError, describeGithubOutage, describeQueueFailing, describeSyncFailure, type ActionId, type ErrorContext } from './github-errors';

const RESUME_AT = '2026-12-05T15:00:00Z';
const RETRY_AT = '2026-12-05T15:05:00Z';
const SUBJECT = { target: 'conversation', itemType: 'Issue' } as const;
const CONTEXT: ErrorContext = { authMethod: 'oauth', contentShown: false, savedCopy: false, autoRetryAt: null, retriesUsedUp: false, canUseToken: true, statedAbove: [] };

const OFFLINE: ConversationError = { kind: 'offline' };
const NOT_FOUND: ConversationError = { kind: 'notFound' };
const FORBIDDEN: ConversationError = { kind: 'forbidden' };
const RATE_LIMITED: ConversationError = { kind: 'rateLimited', resumeAt: RESUME_AT };
const RESTRICTED: ConversationError = { kind: 'restricted', org: 'acme' };
const INSUFFICIENT_SCOPES: ConversationError = { kind: 'insufficientScopes' };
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
    ['insufficient scopes', INSUFFICIENT_SCOPES, {}, 'openOnGithub'],
    ['insufficient scopes, saved copy', INSUFFICIENT_SCOPES, { contentShown: true, savedCopy: true }, 'openOnGithub'],
    ['notFound', NOT_FOUND, {}, 'openOnGithub'],
    ['notFound, saved copy', NOT_FOUND, { contentShown: true, savedCopy: true }, 'openOnGithub'],
    ['restricted, token panel available', RESTRICTED, {}, 'useToken'],
    ['restricted, no token panel', RESTRICTED, { canUseToken: false }, 'openOnGithub'],
    ['gone', { kind: 'gone' }, {}, undefined],
    ['gone, saved copy', { kind: 'gone' }, { contentShown: true, savedCopy: true }, undefined],
    ['sessionEnded', { kind: 'sessionEnded' }, {}, undefined],
    ['sessionEnded, saved copy', { kind: 'sessionEnded' }, { contentShown: true, savedCopy: true }, undefined],
    ['signInUnreadable', { kind: 'signInUnreadable' }, {}, null],
    ['signInUnreadable, saved copy', { kind: 'signInUnreadable' }, { contentShown: true, savedCopy: true }, undefined],
  ])('should give the action for %s', (_name, error, context, expected) => {
    expect(action(error, context)).toBe(expected);
  });

  const SAVED = { contentShown: true, savedCopy: true };
  const AUTOMATIC = { autoRetryAt: RETRY_AT };
  const USED_UP = { retriesUsedUp: true };
  const TIME = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

  it.each<[string, ConversationError, Partial<ErrorContext>, ActionId | null, string]>([
    ['serverError, automatic retry scheduled', SERVER_ERROR, AUTOMATIC, null, 'GitHub had a problem. GitThreads will try again in a moment.'],
    ['serverError, used up', SERVER_ERROR, USED_UP, 'openOnGithub', 'GitHub is still having problems.'],
    ['serverError, saved copy, automatic retry scheduled', SERVER_ERROR, { ...SAVED, ...AUTOMATIC }, null, 'GitHub had a problem, so this may be out of date. GitThreads will try again in a moment.'],
    ['serverError, saved copy, used up', SERVER_ERROR, { ...SAVED, ...USED_UP }, 'openOnGithub', 'GitHub is still having problems, so this may be out of date.'],
    ['insufficient scopes', INSUFFICIENT_SCOPES, {}, 'openOnGithub', 'GitThreads has insufficient permission to load this conversation.'],
    ['insufficient scopes, saved copy', INSUFFICIENT_SCOPES, SAVED, 'openOnGithub', 'GitThreads has insufficient permission to load this conversation. This may be out of date.'],
    ['rateLimited, automatic retry scheduled', RATE_LIMITED, AUTOMATIC, null, `GitHub's rate limit was reached. You don't need to do anything. GitThreads will try again at ${TIME(RETRY_AT)}.`],
    ['rateLimited, used up', RATE_LIMITED, USED_UP, 'openOnGithub', "GitHub's rate limit was reached. GitThreads stopped trying again."],
    ['rateLimited, saved copy, automatic retry scheduled', RATE_LIMITED, { ...SAVED, ...AUTOMATIC }, null, `GitHub's rate limit was reached. You don't need to do anything. GitThreads will try again at ${TIME(RETRY_AT)}. This may be out of date.`],
    ['rateLimited, saved copy, used up', RATE_LIMITED, { ...SAVED, ...USED_UP }, 'openOnGithub', "GitHub's rate limit was reached. GitThreads stopped trying again. This may be out of date."],
    ['other, Try again ready', OTHER, {}, 'retry', 'GitHub returned an error.'],
    ['other, used up', OTHER, USED_UP, 'openOnGithub', 'GitHub returned an error.'],
    ['other, saved copy, Try again ready', OTHER, SAVED, 'retry', 'GitHub returned an error. This may be out of date.'],
    ['other, saved copy, used up', OTHER, { ...SAVED, ...USED_UP }, 'openOnGithub', 'GitHub returned an error. This may be out of date.'],
  ])('should give the action and wording for %s', (_name, error, context, expectedAction, description) => {
    expect(describeGithubError(error, SUBJECT, { ...CONTEXT, ...context })).toMatchObject({ action: expectedAction, description });
  });

  it.each<[string, ConversationError, Partial<ErrorContext>, string]>([
    ['serverError', SERVER_ERROR, AUTOMATIC, 'warning'],
    ['rateLimited', RATE_LIMITED, AUTOMATIC, 'warning'],
    ['forbidden', FORBIDDEN, {}, 'warning'],
    ['notFound', { kind: 'notFound' }, {}, 'warning'],
    ['restricted', RESTRICTED, {}, 'warning'],
    ['other, which waits on Try again', OTHER, {}, 'critical'],
    ['other, with content shown', OTHER, { contentShown: true }, 'warning'],
  ])('should mark only a failure the reader must resolve as critical: %s', (_name, error, context, variant) => {
    expect(describeGithubError(error, SUBJECT, { ...CONTEXT, ...context })?.variant).toBe(variant);
  });

  const ABOVE_RATE_LIMIT = { statedAbove: [RATE_LIMITED] };

  it.each<[string, ConversationError, Partial<ErrorContext>, { variant: string; description: string | null; action: ActionId | null } | null]>([
    ['nothing above, nothing shown', SERVER_ERROR, AUTOMATIC, { variant: 'warning', description: 'GitHub had a problem. GitThreads will try again in a moment.', action: null }],
    ['the same reason above, nothing shown', RATE_LIMITED, { ...AUTOMATIC, ...ABOVE_RATE_LIMIT }, { variant: 'muted', description: null, action: null }],
    ['the same reason above, used up', RATE_LIMITED, { ...USED_UP, ...ABOVE_RATE_LIMIT }, { variant: 'muted', description: null, action: 'openOnGithub' }],
    ['the same reason above, content shown', RATE_LIMITED, { ...AUTOMATIC, ...SAVED, ...ABOVE_RATE_LIMIT }, null],
    ['a server error above a server error', SERVER_ERROR, { ...AUTOMATIC, statedAbove: [SERVER_ERROR] }, { variant: 'muted', description: null, action: null }],
    ['the same message above', OTHER, { statedAbove: [OTHER] }, { variant: 'muted', description: null, action: 'retry' }],
    ['another message above', OTHER, { statedAbove: [{ kind: 'other', message: 'Something else.' }] }, { variant: 'warning', description: 'GitHub returned an error.', action: 'retry' }],
    ['another reason above', SERVER_ERROR, { ...AUTOMATIC, ...ABOVE_RATE_LIMIT }, { variant: 'warning', description: 'GitHub had a problem. GitThreads will try again in a moment.', action: null }],
  ])('should account for a banner above with %s', (_name, error, context, expected) => {
    const entry = describeGithubError(error, SUBJECT, { ...CONTEXT, ...context });

    expect(entry === null ? null : { variant: entry.variant, description: entry.description, action: entry.action }).toEqual(expected);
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
    ['refused', { kind: 'refused', reason: { kind: 'notMerged' } }, ['viewPullRequest']],
    ['githubDenied', { kind: 'refused', reason: { kind: 'githubDenied', message: 'Cannot delete a protected branch.' } }, ['viewPullRequest']],
    ['offline', request(OFFLINE), ['viewPullRequest', 'deleteAgain']],
    ['rateLimited', request(RATE_LIMITED), ['viewPullRequest', 'deleteAgain']],
    ['serverError', request(SERVER_ERROR), ['viewPullRequest', 'deleteAgain']],
    ['other', request(OTHER), ['viewPullRequest', 'deleteAgain']],
    ['gone', request({ kind: 'gone' }), null],
    ['sessionEnded', request({ kind: 'sessionEnded' }), null],
    ['signInUnreadable', request({ kind: 'signInUnreadable' }), null],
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

  it('should show GitHub denial as written', () => {
    expect(describeDeleteBranchFailure({ kind: 'refused', reason: { kind: 'githubDenied', message: 'Denied text.' } }, READY)?.description).toBe('Denied text.');
  });

  it('should name the organization that blocks the app, when GitHub named one', () => {
    const description = (org: string | null) => describeDeleteBranchFailure({ kind: 'refused', reason: { kind: 'orgBlocked', org } }, READY)?.description;
    expect(description('acme-org')).toBe("acme-org hasn't approved GitThreads. You can delete the branch on GitHub.");
    expect(description(null)).toBe("The organization hasn't approved GitThreads. You can delete the branch on GitHub.");
  });
});

describe('describeQueueFailing', () => {
  const at = formatTime(RETRY_AT);
  const failing = (partial: Partial<QueueFailing>): QueueFailing => ({ kinds: [], autoDone: false, retryAt: RETRY_AT, ...partial });

  it.each<[string, Partial<QueueFailing>, string]>([
    ['done', { kinds: ['done'] }, `Couldn't mark threads as done. You don't need to do anything. GitThreads will try again at ${at}.`],
    ['read', { kinds: ['read'] }, `Couldn't mark threads as read. You don't need to do anything. GitThreads will try again at ${at}.`],
    ['unsubscribe', { kinds: ['unsubscribe'] }, `Couldn't unsubscribe from threads. You don't need to do anything. GitThreads will try again at ${at}.`],
    ['subscribe', { kinds: ['subscribe'] }, `Couldn't subscribe to threads. You don't need to do anything. GitThreads will try again at ${at}.`],
    ['auto-done only', { autoDone: true }, `Auto-done couldn't mark threads as done. You don't need to do anything. GitThreads will try again at ${at}.`],
    ['two kinds', { kinds: ['done', 'read'] }, `Couldn't update threads. You don't need to do anything. GitThreads will try again at ${at}.`],
    ['auto-done and a user kind', { kinds: ['done'], autoDone: true }, `Couldn't update threads. You don't need to do anything. GitThreads will try again at ${at}.`],
  ])('should word %s', (_name, partial, expected) => {
    expect(describeQueueFailing(failing(partial))).toBe(expected);
  });

  it.each<[string, Partial<QueueFailing>]>([
    ['nothing is failing', {}],
    ['the next sync time is not known', { kinds: ['done'], retryAt: null }],
  ])('should show no notice when %s', (_name, partial) => {
    expect(describeQueueFailing(failing(partial))).toBeNull();
  });
});

describe('describeSyncFailure', () => {
  const at = formatTime(RETRY_AT);
  const failing = (incidents: string[]) => describeSyncFailure('failing', { retryAt: RETRY_AT, hasInbox: true, incidents });

  it.each<[string, string[], string, boolean]>([
    ['no incident', [], `Couldn't update your inbox. You don't need to do anything. GitThreads will try again at ${at}.`, false],
    ['one incident', ['Disruption with some GitHub services'], `Couldn't update your inbox because GitHub has an incident. GitThreads will try again at ${at}.`, true],
    ['several incidents', ['Incident A', 'Incident B'], `Couldn't update your inbox because GitHub has incidents. GitThreads will try again at ${at}.`, true],
  ])('should word a failing sync with %s', (_name, incidents, text, viewStatus) => {
    expect(failing(incidents)).toMatchObject({ text, viewStatus });
  });
});

describe('describeGithubOutage', () => {
  const at = formatTime(RETRY_AT);

  it.each<[string, string[], string]>([
    ['one service', ['Pull Requests'], 'GitHub reports an outage in Pull Requests.'],
    ['two services', ['Issues', 'Pull Requests'], 'GitHub reports an outage in Issues and Pull Requests.'],
    ['three services', ['API Requests', 'Issues', 'Pull Requests'], 'GitHub reports an outage in several services.'],
  ])('should name %s', (_name, services, lead) => {
    expect(describeGithubOutage(services, null).text).toBe(`${lead} Some updates may not reach GitThreads until it's fixed.`);
  });

  it('should state the retry time instead when the sync is failing', () => {
    expect(describeGithubOutage(['Pull Requests'], RETRY_AT).text).toBe(`Couldn't update your inbox because GitHub has an outage in Pull Requests. GitThreads will try again at ${at}.`);
  });
});

describe('describeNewsLoadFailure', () => {
  const NEXT_CHECK_AT = '2026-12-05T15:05:00Z';

  it.each([
    ['offline, where the app banner gives the reason', true, null, 'muted'],
    ['online, where nothing else explains it', false, `GitThreads will check again at ${formatTime(NEXT_CHECK_AT)}.`, 'warning'],
  ])('should give the title and, when nothing above explains it, the next check time when %s', (_name, offline, description, variant) => {
    const entry = describeNewsLoadFailure({ offline, nextCheckAt: NEXT_CHECK_AT });

    expect(entry).toMatchObject({ title: "Couldn't load the GitHub news", description, variant });
  });
});
