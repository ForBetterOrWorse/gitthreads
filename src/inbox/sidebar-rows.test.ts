import { describe, expect, it } from 'vitest';
import type { Thread } from '../ipc/bindings/Thread';
import { buildNavTree } from './build-nav-tree';
import { isNavShown, sidebarShown } from './sidebar-rows';

function makeThread(id: string, overrides: Partial<Thread> = {}): Thread {
  return {
    id,
    repoFullName: 'acme/web',
    orgLogin: 'acme',
    orgAvatarUrl: '',
    repoName: 'web',
    isPrivate: false,
    subjectType: 'Issue',
    title: id,
    number: 1,
    reason: 'subscribed',
    ownerType: 'organization',
    attention: [{ category: 'mention', events: [{ id: 'e', createdAt: '2026-01-01T00:00:00Z' }], latestEventAt: '2026-01-01T00:00:00Z', unread: true, teams: [] }],
    isAuthor: false,
    advisoryId: null,
    deploymentRun: null,
    isFromViewerPr: false,
    ciOutcome: null,
    rowKey: id,
    notificationIds: [id],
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

const tree = buildNavTree(
  [
    makeThread('a'),
    makeThread('b', { attention: [], repoFullName: 'acme/api', repoName: 'api' }),
    makeThread('c', { attention: [], repoFullName: 'me/notes', repoName: 'notes', orgLogin: 'me', ownerType: 'user' }),
    makeThread('d', { attention: [], repoFullName: 'bob/lib', repoName: 'lib', orgLogin: 'bob', ownerType: 'user' }),
  ],
  'me'
);

const logins = (owners: { login: string }[]) => owners.map((owner) => owner.login);

describe('sidebarShown', () => {
  it("should leave out Requested your team's review with nothing stored and show everything else", () => {
    const shown = sidebarShown(tree, {});

    expect(shown.categories).toEqual(['mention', 'team-mention', 'review-requested', 'assign', 'approval-requested', 'security-alert']);
    expect(shown).toMatchObject({ bookmarked: true, yourPrs: true, yourIssues: true, needAttention: true });
    expect(logins(shown.groups.organizations)).toEqual(['acme']);
  });

  it('should leave out a priority group, a category, and a repo that are Off', () => {
    const shown = sidebarShown(tree, { 'group:your-prs': false, 'group:bookmarked': false, 'category:mention': false, 'repo:acme/api': false, 'category:team-review-requested': true });

    expect(shown.yourPrs).toBe(false);
    expect(shown.bookmarked).toBe(false);
    expect(shown.categories).not.toContain('mention');
    expect(shown.categories).toContain('team-review-requested');
    expect(shown.groups.organizations[0].repos.map((repo) => repo.name)).toEqual(['web']);
  });

  it('should take every category with Need attention when it is Off', () => {
    const shown = sidebarShown(tree, { 'group:need-attention': false, 'category:team-review-requested': true });

    expect(shown.needAttention).toBe(false);
    expect(shown.categories).toEqual([]);
  });

  it('should take the repos with an owner that is Off and every owner with a group that is Off', () => {
    const shown = sidebarShown(tree, { 'owner:acme': false, 'group:people': false });

    expect(logins(shown.groups.organizations)).toEqual([]);
    expect(logins(shown.groups.people)).toEqual([]);
    expect(logins(shown.groups.viewer)).toEqual(['me']);
  });

  it('should keep the counts of rows that stay, even when a repo under them is Off', () => {
    const shown = sidebarShown(tree, { 'repo:acme/api': false });

    expect(shown.groups.organizations[0].repos.map((repo) => repo.name)).toEqual(['web']);
    expect(shown.groups.organizations[0].unread).toBe(tree.groups.organizations[0].unread);
    expect(tree.groups.organizations[0].repos.map((repo) => repo.name)).toEqual(['api', 'web']);
  });
});

describe('isNavShown', () => {
  it.each([
    ['Inbox', { kind: 'inbox' }, { 'group:your-prs': false }, true],
    ['Your PRs with its group Off', { kind: 'authored', subject: 'pr' }, { 'group:your-prs': false }, false],
    ['Your issues when only Your PRs is Off', { kind: 'authored', subject: 'issue' }, { 'group:your-prs': false }, true],
    ['Bookmarked with its group Off', { kind: 'bookmarked' }, { 'group:bookmarked': false }, false],
    ['Need attention with its group Off', { kind: 'attention' }, { 'group:need-attention': false }, false],
    ['a category under Need attention that is Off', { kind: 'attention', category: 'mention' }, { 'group:need-attention': false }, false],
    ['a category that is Off', { kind: 'attention', category: 'assign' }, { 'category:assign': false }, false],
    ['a category on a fresh account is On', { kind: 'attention', category: 'mention' }, {}, true],
    ['a repo that is Off', { kind: 'repo', repo: 'acme/web' }, { 'repo:acme/web': false }, false],
    ['a repo whose owner is Off', { kind: 'repo', repo: 'acme/web' }, { 'owner:acme': false }, false],
    ['a repo whose owner group is Off', { kind: 'repo', repo: 'bob/lib' }, { 'group:people': false }, false],
    ['a repo in a group that is not Off', { kind: 'repo', repo: 'bob/lib' }, { 'group:organizations': false }, true],
    ['a repo with no threads whose owner is Off', { kind: 'repo', repo: 'gone/repo' }, { 'owner:gone': false }, false],
  ] as const)('should say %s is shown: %s', (_name, nav, rows, expected) => {
    expect(isNavShown(nav, tree, rows)).toBe(expected);
  });
});
