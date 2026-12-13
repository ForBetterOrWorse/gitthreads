import { describe, expect, it } from 'vitest';
import { installTauriMocks } from '../test/tauri-mocks';
import type { SignInError } from './bindings/SignInError';
import {
  isConversationError,
  isDeleteBranchError,
  isBackupError,
  isDeviceSignInFailure,
  isExportError,
  isSignInError,
  isSignOutError,
  markDone,
  markRead,
  markUnread,
  setBookmarked,
  signIn,
  startDeviceSignIn,
  subscribe,
  unsubscribe,
} from './commands';

describe('commands', () => {
  it.each<SignInError>([
    { kind: 'missingScopes', missing: ['repo'] },
    { kind: 'extraScopes', extra: ['user'] },
    { kind: 'storage', cause: 'diskFull' },
  ])('should reject signIn with the typed SignInError $kind', async (error) => {
    installTauriMocks({
      sign_in: () => {
        throw error;
      },
    });
    const caught = await signIn('ghp_x').catch((value: unknown) => value);
    expect(caught).toEqual(error);
    expect(isSignInError(caught)).toBe(true);
  });

  it('should reject startDeviceSignIn with a typed DeviceSignInFailure', async () => {
    installTauriMocks({
      start_device_sign_in: () => {
        throw { kind: 'disabled' };
      },
    });
    const caught = await startDeviceSignIn().catch((value: unknown) => value);
    expect(caught).toEqual({ kind: 'disabled' });
    expect(isDeviceSignInFailure(caught)).toBe(true);
    expect(isDeviceSignInFailure({ kind: 'bogus' })).toBe(false);
    expect(isDeviceSignInFailure('denied')).toBe(false);
  });

  it('should not treat other values as a SignInError', () => {
    expect(isSignInError('boom')).toBe(false);
    expect(isSignInError(null)).toBe(false);
    expect(isSignInError({ kind: 'other' })).toBe(false);
  });

  it('should pass the ids to each triage wrapper and return the outcome', async () => {
    const outcome = { threads: [], removedThreadIds: ['b'] };
    const calls: unknown[] = [];
    installTauriMocks({
      mark_read: (args) => {
        calls.push(['mark_read', args]);
        return outcome;
      },
      mark_unread: (args) => {
        calls.push(['mark_unread', args]);
        return { threads: [], removedThreadIds: [] };
      },
      mark_done: (args) => {
        calls.push(['mark_done', args]);
        return { threads: [], removedThreadIds: [] };
      },
      unsubscribe: (args) => {
        calls.push(['unsubscribe', args]);
        return { threads: [], removedThreadIds: [] };
      },
      subscribe: (args) => {
        calls.push(['subscribe', args]);
        return { threads: [], removedThreadIds: [] };
      },
      set_bookmarked: (args) => {
        calls.push(['set_bookmarked', args]);
        return { threads: [], removedThreadIds: [] };
      },
    });
    await expect(markRead(['a', 'b'])).resolves.toEqual(outcome);
    await markUnread(['a']);
    await markDone(['a']);
    await unsubscribe(['a']);
    await subscribe(['a']);
    await setBookmarked(['a'], true);
    expect(calls).toEqual([
      ['mark_read', { ids: ['a', 'b'] }],
      ['mark_unread', { ids: ['a'] }],
      ['mark_done', { ids: ['a'] }],
      ['unsubscribe', { ids: ['a'] }],
      ['subscribe', { ids: ['a'] }],
      ['set_bookmarked', { ids: ['a'], bookmarked: true }],
    ]);
  });

  it('should recognize conversation errors with isConversationError', () => {
    expect(isConversationError({ kind: 'forbidden', message: 'no' })).toBe(true);
    expect(isConversationError({ kind: 'offline' })).toBe(true);
    expect(isConversationError({ kind: 'sessionEnded' })).toBe(true);
    expect(isConversationError({ kind: 'invalid' })).toBe(false);
    expect(isConversationError('offline')).toBe(false);
    expect(isConversationError(null)).toBe(false);
  });

  it('should recognize delete branch errors with isDeleteBranchError', () => {
    const pullRequestUrl = 'https://github.com/o/r/pull/1';
    expect(isDeleteBranchError({ failure: { kind: 'refused', reason: { kind: 'notMerged' } }, pullRequestUrl })).toBe(true);
    expect(isDeleteBranchError({ failure: { kind: 'refused', reason: { kind: 'githubDenied', message: 'Protected' } }, pullRequestUrl })).toBe(true);
    expect(isDeleteBranchError({ failure: { kind: 'request', error: { kind: 'sessionEnded' } }, pullRequestUrl })).toBe(true);
    expect(isDeleteBranchError({ failure: { kind: 'refused', reason: { kind: 'notMerged' } } })).toBe(false);
    expect(isDeleteBranchError({ failure: { kind: 'refused', reason: 'No' }, pullRequestUrl })).toBe(false);
    expect(isDeleteBranchError({ failure: { kind: 'refused' }, pullRequestUrl })).toBe(false);
    expect(isDeleteBranchError({ failure: { kind: 'request', error: { kind: 'invalid' } }, pullRequestUrl })).toBe(false);
    expect(isDeleteBranchError({ failure: { kind: 'unknown' }, pullRequestUrl })).toBe(false);
    expect(isDeleteBranchError({ reason: 'No', pullRequestUrl })).toBe(false);
    expect(isDeleteBranchError({ kind: 'offline' })).toBe(false);
    expect(isDeleteBranchError('No')).toBe(false);
    expect(isDeleteBranchError(null)).toBe(false);
  });

  it.each([{ kind: 'credentialAccess' }, { kind: 'other' }])('should treat $kind as a SignOutError', (value) => {
    expect(isSignOutError(value)).toBe(true);
  });

  it.each(['boom', null, { kind: 'network' }])('should not treat %j as a SignOutError', (value) => {
    expect(isSignOutError(value)).toBe(false);
  });

  it.each([{ kind: 'diskFull' }, { kind: 'noAccess' }, { kind: 'other' }])('should treat $kind as an ExportError', (value) => {
    expect(isExportError(value)).toBe(true);
  });

  it.each(['boom', null, { kind: 'damaged' }])('should not treat %j as an ExportError', (value) => {
    expect(isExportError(value)).toBe(false);
  });

  it.each([{ kind: 'notABackup' }, { kind: 'tooNew' }, { kind: 'damaged' }, { kind: 'otherAccount', signedIn: 'octocat' }, { kind: 'other' }])('should treat $kind as a BackupError', (value) => {
    expect(isBackupError(value)).toBe(true);
  });

  it.each(['boom', null, { kind: 'diskFull' }])('should not treat %j as a BackupError', (value) => {
    expect(isBackupError(value)).toBe(false);
  });
});
