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
    workflowsNeedApproval: false,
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
  it('should leave out Requested team review with nothing stored and show everything else', () => {
    const shown = sidebarShown(tree, {});

    expect(shown.categories).toEqual(['mention', 'team-mention', 'review-requested', 'assign', 'approval-requested', 'security-alert']);
    expect(shown).toMatchObject({ bookmarked: true, yourPrs: true, yourIssues: true, needAttention: true });
    expect(logins(shown.owners)).toEqual(['me', 'acme', 'bob']);
  });

  it('should leave out a priority group, a category, and a repo that are Off', () => {
    const shown = sidebarShown(tree, { 'group:your-prs': false, 'group:bookmarked': false, 'category:mention': false, 'repo:acme/api': false, 'category:team-review-requested': true });

    expect(shown.yourPrs).toBe(false);
    expect(shown.bookmarked).toBe(false);
    expect(shown.categories).not.toContain('mention');
    expect(shown.categories).toContain('team-review-requested');
    expect(shown.owners[1].repos.map((repo) => repo.name)).toEqual(['web']);
  });

  it('should take every category with Need attention when it is Off', () => {
    const shown = sidebarShown(tree, { 'group:need-attention': false, 'category:team-review-requested': true });

    expect(shown.needAttention).toBe(false);
    expect(shown.categories).toEqual([]);
  });

  it('should take the repos with an owner that is Off and every owner with Repositories Off', () => {
    expect(logins(sidebarShown(tree, { 'owner:acme': false }).owners)).toEqual(['me', 'bob']);

    expect(sidebarShown(tree, { 'group:repositories': false }).owners).toEqual([]);
  });

  it.each([
    ['every default', {}, 2],
    ['a category Off', { 'category:mention': false }, 1],
    ['Need attention Off', { 'group:need-attention': false }, 0],
    ['Requested team review On, which never counts', { 'category:team-review-requested': true }, 2],
  ])('should count in Need attention only the categories that are On: %s', (_, rows, unread) => {
    const item = (category: 'mention' | 'assign' | 'team-review-requested') => ({ category, events: [{ id: category, createdAt: '2026-01-01T00:00:00Z' }], latestEventAt: '2026-01-01T00:00:00Z', unread: true, teams: [] });
    const counted = buildNavTree([makeThread('e', { attention: [item('mention'), item('assign'), item('team-review-requested')] })], 'me');

    expect(sidebarShown(counted, rows).needAttentionUnread).toBe(unread);
    expect(counted.inboxUnread).toBe(1);
  });

  it('should count only the repos that are On in their owner', () => {
    const shown = sidebarShown(tree, { 'repo:acme/api': false });

    expect(shown.owners[1].repos.map((repo) => repo.name)).toEqual(['web']);
    expect(shown.owners[1].unread).toBe(1);
    expect(tree.owners[1].unread).toBe(2);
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
    ['a repo with Repositories Off', { kind: 'repo', repo: 'bob/lib' }, { 'group:repositories': false }, false],
    ['a repo when only another owner is Off', { kind: 'repo', repo: 'bob/lib' }, { 'owner:acme': false }, true],
    ['a repo with no threads whose owner is Off', { kind: 'repo', repo: 'gone/repo' }, { 'owner:gone': false }, false],
  ] as const)('should say %s is shown: %s', (_name, nav, rows, expected) => {
    expect(isNavShown(nav, tree, rows)).toBe(expected);
  });
});
