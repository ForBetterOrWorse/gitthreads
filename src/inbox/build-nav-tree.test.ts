import { describe, expect, it } from 'vitest';
import type { AttentionCategory } from '../ipc/bindings/AttentionCategory';
import type { Thread } from '../ipc/bindings/Thread';
import type { ThreadAttention } from '../ipc/bindings/ThreadAttention';
import { UI_RULES_FIXTURE } from '../test/ui-rules-fixture';
import { buildNavTree } from './build-nav-tree';

let nextId = 0;
function makeThread(overrides: Partial<Thread> = {}): Thread {
  nextId += 1;
  return {
    id: `t${nextId}`,
    repoFullName: 'acme/web',
    orgLogin: 'acme',
    orgAvatarUrl: '',
    repoName: 'web',
    isPrivate: false,
    subjectType: 'Issue',
    title: 'Title',
    number: 1,
    reason: 'subscribed',
    ownerType: 'organization',
    attention: [],
    isAuthor: false,
    advisoryId: null,
    deploymentRun: null,
    isFromViewerPr: false,
    ciOutcome: null,
    rowKey: overrides.id ?? `t${nextId}`,
    notificationIds: [overrides.id ?? `t${nextId}`],
    canUnsubscribe: true,
    failedWorkflows: [],
    openedByBot: false,
    subjectState: null,
    isDraft: false,
    closeReason: null,
    unread: true,
    updatedAt: '2026-01-01T00:00:00Z',
    activityAt: '2026-01-01T00:00:00Z',
    updates: [],
    bookmarked: false,
    reminder: null,
    unsubscribed: false,
    isDone: false,
    newSince: null,
    branchDeletable: false,
    authorLogin: null,
    authorAvatarUrl: null,
    authorAssociation: null,
    checkStatus: null,
    ...overrides,
  };
}

function item(category: AttentionCategory, unread = true): ThreadAttention {
  return { category, events: [{ id: 'e1', createdAt: '2026-01-01T00:00:00Z' }], latestEventAt: '2026-01-01T00:00:00Z', unread, teams: [] };
}

function logins(nodes: { login: string }[]): string[] {
  return nodes.map((node) => node.login);
}

describe('buildNavTree', () => {
  it('should count due reminders, on Done and read threads too, and not unread threads whose reminder is not due', () => {
    const dueAt = '2026-02-01T09:00:00Z';
    const due = { dueAt, isDue: true, leavesAt: null };
    const upcoming = { dueAt, isDue: false, leavesAt: null };
    const opened = { dueAt, isDue: false, leavesAt: '2026-02-09T09:00:00Z' };

    const tree = buildNavTree([makeThread({ isDone: true, reminder: due }), makeThread({ unread: false, reminder: due }), makeThread({ reminder: upcoming }), makeThread({ reminder: opened }), makeThread()], 'me');

    expect(tree.remindersDue).toBe(2);
  });

  it.each([
    ['only a Done thread with an upcoming reminder', [{ isDone: true, reminder: { dueAt: '2026-02-01T09:00:00Z', isDue: false, leavesAt: null } }], true],
    ['no thread with a reminder', [{}], false],
  ])('should say whether there are reminders with %s', (_name, overrides, expected) => {
    expect(buildNavTree(overrides.map(makeThread), 'me').hasReminders).toBe(expected);
  });

  it('should take the owner avatar from the first thread that has one', () => {
    const tree = buildNavTree([makeThread({ orgAvatarUrl: '' }), makeThread({ orgAvatarUrl: 'https://a/1' }), makeThread({ orgAvatarUrl: 'https://a/2' })], 'me');

    expect(tree.groups.organizations[0].avatarUrl).toBe('https://a/1');
  });

  it('should count only unread threads per owner', () => {
    const tree = buildNavTree([makeThread(), makeThread({ unread: false })], 'me');

    expect(tree.groups.organizations).toEqual([{ login: 'acme', avatarUrl: '', unread: 1, repos: [{ fullName: 'acme/web', name: 'web', unread: 1 }] }]);
  });

  it('should count unread attention items per category, one thread counting once in each category it has', () => {
    const tree = buildNavTree(
      [makeThread({ attention: [item('approval-requested')] }), makeThread({ attention: [item('review-requested'), item('mention')] }), makeThread({ attention: [item('mention', false)] }), makeThread({ attention: [item('mention')], unread: false })],
      'me'
    );

    expect(tree.attention).toEqual({ unread: 4, categories: { mention: 2, 'team-mention': 0, 'review-requested': 1, 'team-review-requested': 0, assign: 0, 'approval-requested': 1, 'security-alert': 0 } });
  });

  it('should leave Done threads out of every count except Bookmarked', () => {
    const tree = buildNavTree([makeThread({ isDone: true }), makeThread({ isDone: true, attention: [item('mention')] }), makeThread({ isDone: true, bookmarked: true }), makeThread({ bookmarked: true })], 'me');

    expect(tree.groups.organizations[0].unread).toBe(1);
    expect(tree.attention.unread).toBe(0);
    expect(tree.bookmarkedUnread).toBe(2);
  });

  it('should count a thread once in Inbox, however many of its items are unread', () => {
    const tree = buildNavTree([makeThread({ attention: [item('mention'), item('assign')] }), makeThread({ unread: false, attention: [item('approval-requested', false)] }), makeThread()], 'me');

    expect(tree.inboxUnread).toBe(2);
  });

  describe('owner groups', () => {
    it('should put the signed-in account in You, ignoring case', () => {
      const tree = buildNavTree([makeThread({ orgLogin: 'MockUser', ownerType: 'user' })], 'mockuser');

      expect(logins(tree.groups.viewer)).toEqual(['MockUser']);
      expect(tree.groups.people).toEqual([]);
    });

    it('should put the account in You even when the repo is typed as an organization', () => {
      const tree = buildNavTree([makeThread({ orgLogin: 'me', ownerType: 'organization' })], 'me');

      expect(logins(tree.groups.viewer)).toEqual(['me']);
      expect(tree.groups.organizations).toEqual([]);
    });

    it('should put other user-typed owners in People and the rest in Organizations', () => {
      const tree = buildNavTree([makeThread({ orgLogin: 'friend', ownerType: 'user' }), makeThread({ orgLogin: 'acme' })], 'me');

      expect(logins(tree.groups.people)).toEqual(['friend']);
      expect(logins(tree.groups.organizations)).toEqual(['acme']);
      expect(tree.groups.viewer).toEqual([]);
    });

    it('should put no owner in You while there is no account', () => {
      const tree = buildNavTree([makeThread({ orgLogin: 'me', ownerType: 'user' })], undefined);

      expect(tree.groups.viewer).toEqual([]);
      expect(logins(tree.groups.people)).toEqual(['me']);
    });

    it('should sort each group A to Z ignoring case, whatever the unread counts', () => {
      const tree = buildNavTree(
        [
          makeThread({ orgLogin: 'beta' }),
          makeThread({ orgLogin: 'Alpha', unread: false }),
          makeThread({ orgLogin: 'gamma' }),
          makeThread({ orgLogin: 'gamma' }),
          makeThread({ orgLogin: 'zed', ownerType: 'user' }),
          makeThread({ orgLogin: 'Amy', ownerType: 'user' }),
        ],
        'me'
      );

      expect(logins(tree.groups.organizations)).toEqual(['Alpha', 'beta', 'gamma']);
      expect(logins(tree.groups.people)).toEqual(['Amy', 'zed']);
    });
  });

  describe('repos under owners', () => {
    const repoThread = (name: string, overrides: Partial<Thread> = {}) => makeThread({ repoFullName: `acme/${name}`, repoName: name, ...overrides });

    it('should group repos under their owner A to Z by name, ignoring case', () => {
      const tree = buildNavTree([repoThread('web'), repoThread('Api'), repoThread('docs'), repoThread('web'), makeThread({ orgLogin: 'beta', repoFullName: 'beta/app', repoName: 'app' })], 'me');

      expect(tree.groups.organizations.map((owner) => [owner.login, owner.repos.map((repo) => repo.name)])).toEqual([
        ['acme', ['Api', 'docs', 'web']],
        ['beta', ['app']],
      ]);
      expect(tree.groups.organizations[0].repos[2]).toEqual({ fullName: 'acme/web', name: 'web', unread: 2 });
    });

    it('should leave out repos whose threads are all Done', () => {
      const tree = buildNavTree([repoThread('web'), repoThread('old', { isDone: true }), repoThread('older', { isDone: true, bookmarked: true })], 'me');

      expect(tree.groups.organizations[0].repos.map((repo) => repo.name)).toEqual(['web']);
    });

    it('should keep a repo with only read threads at zero unread', () => {
      const tree = buildNavTree([repoThread('web', { unread: false })], 'me');

      expect(tree.groups.organizations[0].repos).toEqual([{ fullName: 'acme/web', name: 'web', unread: 0 }]);
    });

    it('should set the owner unread to the sum of its repos unread', () => {
      const tree = buildNavTree([repoThread('web'), repoThread('web'), repoThread('api'), repoThread('docs', { unread: false })], 'me');

      expect(tree.groups.organizations[0].unread).toBe(3);
      expect(tree.groups.organizations[0].repos.map((repo) => repo.unread)).toEqual([1, 0, 2]);
    });
  });

  describe('lifted threads', () => {
    const authoredPr = (overrides: Partial<Thread> = {}) => makeThread({ subjectType: 'PullRequest', isAuthor: true, ...overrides });
    const authoredIssue = (overrides: Partial<Thread> = {}) => makeThread({ subjectType: 'Issue', isAuthor: true, ...overrides });

    it('should count unread authored threads per subject in any state, and read threads not at all', () => {
      const tree = buildNavTree([authoredPr(), authoredPr({ subjectState: 'merged' }), authoredPr({ unread: false }), authoredIssue({ subjectState: 'closed' }), authoredIssue()], 'me');

      expect(tree.authored).toEqual({ prs: 2, issues: 2 });
    });

    it('should leave Done and non-author threads out of the authored counts', () => {
      const tree = buildNavTree([authoredPr({ isDone: true }), authoredPr({ isAuthor: false }), makeThread({ subjectType: 'Discussion', isAuthor: true })], 'me');

      expect(tree.authored).toEqual({ prs: 0, issues: 0 });
    });

    it('should leave authored threads out of their repo and hide a repo and owner with nothing left', () => {
      const tree = buildNavTree([authoredPr(), authoredIssue({ orgLogin: 'beta', repoFullName: 'beta/api', repoName: 'api' }), makeThread({ repoFullName: 'acme/docs', repoName: 'docs' })], 'me');

      expect(tree.groups.organizations.map((owner) => [owner.login, owner.repos.map((repo) => repo.name)])).toEqual([['acme', ['docs']]]);
    });

    it('should leave a thread with an approval request or security alert out of its repo, even when authored', () => {
      const tree = buildNavTree([makeThread({ attention: [item('approval-requested')] }), authoredPr({ attention: [item('security-alert')] })], 'me');

      expect(tree.groups.organizations).toEqual([]);
      expect(tree.authored).toEqual({ prs: 0, issues: 0 });
      expect(tree.attention.unread).toBe(2);
    });

    it('should keep a thread with only event items in its repo list count', () => {
      const tree = buildNavTree([makeThread({ attention: [item('mention')] })], 'me');

      expect(tree.groups.organizations[0].repos).toEqual([{ fullName: 'acme/web', name: 'web', unread: 1 }]);
    });
  });

  it('should count the same unread items as the app icon badge', () => {
    expect(buildNavTree(UI_RULES_FIXTURE.threads, 'octocat').inboxUnread).toBe(UI_RULES_FIXTURE.inboxUnread);
  });
});
