import { describe, expect, it } from 'vitest';
import type { AttentionCategory } from '../ipc/bindings/AttentionCategory';
import type { Thread } from '../ipc/bindings/Thread';
import type { ThreadAttention } from '../ipc/bindings/ThreadAttention';
import type { ThreadCheckStatus } from '../ipc/bindings/ThreadCheckStatus';
import { NO_FILTERS, type ListFilters, type NavKey, type ReadFilter, type StatusFilter } from '../store/view-store';
import searchFixture from '../test/thread-search-fixture.json';
import { ATTENTION_ORDER, buildNavTree } from './build-nav-tree';
import { isItemUnread, itemKey, listNoun, parseItemKey, resolveItem, selectItems, showsRepoName, teamsInList } from './select-items';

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

function item(category: AttentionCategory, overrides: Partial<ThreadAttention> = {}): ThreadAttention {
  return { category, events: [{ id: 'e1', createdAt: '2026-01-01T00:00:00Z' }], latestEventAt: '2026-01-01T00:00:00Z', unread: true, teams: [], ...overrides };
}

function select(threads: Thread[], options: Partial<Parameters<typeof selectItems>[1]> = {}): string[] {
  return selectItems(threads, { nav: { kind: 'inbox' }, filters: NO_FILTERS, query: '', scope: 'view', categories: ATTENTION_ORDER, ...options }).map((entry) => entry.key);
}

describe('selectItems', () => {
  it.each(searchFixture)('should agree with the thread search on whether "$query" matches "$title" #$number', ({ title, number, advisoryId = null, query, matches }) => {
    expect(select([makeThread({ title, number, advisoryId })], { query })).toHaveLength(matches ? 1 : 0);
  });

  describe('Inbox', () => {
    it('should list every non-Done thread once as a thread item, including one with attention items', () => {
      const mentioned = makeThread({ attention: [item('mention'), item('assign')] });
      const approval = makeThread({ attention: [item('approval-requested')] });
      const authored = makeThread({ isAuthor: true, subjectType: 'PullRequest', subjectState: 'merged' });
      const done = makeThread({ isDone: true, attention: [item('mention')] });

      expect(select([mentioned, approval, authored, done]).sort()).toEqual([mentioned.id, approval.id, authored.id].sort());
    });

    it('should order threads by update, newest first', () => {
      const newer = makeThread({ activityAt: '2026-01-02T00:00:00Z', attention: [item('mention', { latestEventAt: '2026-01-02T00:00:00Z' })] });
      const older = makeThread({ activityAt: '2026-01-01T00:00:00Z' });

      expect(select([older, newer])).toEqual([newer.id, older.id]);
    });

    it('should keep the same unread entry when only the mention of an unread thread is read', () => {
      const before = makeThread({ attention: [item('mention')] });
      const after = { ...before, attention: [item('mention', { unread: false })] };

      for (const thread of [before, after]) {
        const items = selectItems([thread], { nav: { kind: 'inbox' }, filters: NO_FILTERS, query: '', scope: 'view', categories: ATTENTION_ORDER });
        expect(items.map((entry) => [entry.key, isItemUnread(entry)])).toEqual([[thread.id, true]]);
      }
    });

    it('should keep a read thread with an unread attention item under the Unread filter', () => {
      const readThreadUnreadItem = makeThread({ unread: false, attention: [item('mention')] });
      const read = makeThread({ unread: false, attention: [item('mention', { unread: false })] });

      expect(select([readThreadUnreadItem, read], { filters: { ...NO_FILTERS, readStates: ['unread'] } })).toEqual([readThreadUnreadItem.id]);
    });

    it('should have as many unread rows as the Inbox count', () => {
      const threads = [
        makeThread({ attention: [item('mention'), item('assign', { unread: false })] }),
        makeThread({ unread: false, attention: [item('approval-requested')] }),
        makeThread({ unread: false, attention: [item('security-alert', { unread: false })] }),
        makeThread({ isAuthor: true, subjectType: 'PullRequest' }),
        makeThread({ isAuthor: true, subjectType: 'Issue', unread: false }),
        makeThread({ orgLogin: 'me', repoFullName: 'me/dots' }),
        makeThread({ isDone: true, bookmarked: true }),
      ];

      expect(select(threads, { filters: { ...NO_FILTERS, readStates: ['unread'] } })).toHaveLength(buildNavTree(threads, 'me').inboxUnread);
    });
  });

  describe('attention views', () => {
    it('should give one item per thread and category in the parent view', () => {
      const both = makeThread({ attention: [item('mention'), item('review-requested')] });
      const one = makeThread({ attention: [item('mention')] });
      const plain = makeThread();

      expect(select([both, one, plain], { nav: { kind: 'attention' } })).toEqual([`${both.id}:mention`, `${both.id}:review-requested`, `${one.id}:mention`]);
    });

    it('should give one item per thread in a category view, carrying that category', () => {
      const both = makeThread({ attention: [item('mention'), item('review-requested')] });
      const team = makeThread({ attention: [item('team-mention')] });

      const items = selectItems([both, team], { nav: { kind: 'attention', category: 'review-requested' }, filters: NO_FILTERS, query: '', scope: 'view', categories: ATTENTION_ORDER });

      expect(items.map((entry) => [entry.key, entry.attention?.category])).toEqual([[`${both.id}:review-requested`, 'review-requested']]);
    });

    it('should leave out items of a category that is Off, in the parent view and in its own', () => {
      const both = makeThread({ attention: [item('mention'), item('team-review-requested')] });
      const categories: AttentionCategory[] = ['mention'];

      expect(select([both], { nav: { kind: 'attention' }, categories })).toEqual([`${both.id}:mention`]);
      expect(select([both], { nav: { kind: 'attention', category: 'team-review-requested' }, categories })).toEqual([]);
      expect(select([both], { categories })).toEqual([both.id]);
    });

    it('should leave out Done threads', () => {
      const done = makeThread({ attention: [item('mention')], isDone: true });

      expect(select([done], { nav: { kind: 'attention' } })).toEqual([]);
    });

    it('should sort by the newest event, not by the thread update time', () => {
      const old = makeThread({ activityAt: '2026-05-01T00:00:00Z', attention: [item('mention', { latestEventAt: '2026-01-01T00:00:00Z' })] });
      const fresh = makeThread({ activityAt: '2026-02-01T00:00:00Z', attention: [item('mention', { latestEventAt: '2026-03-01T00:00:00Z' })] });

      expect(select([old, fresh], { nav: { kind: 'attention' } })).toEqual([`${fresh.id}:mention`, `${old.id}:mention`]);
    });

    it('should filter Unread by the item, not by the thread', () => {
      const readItem = makeThread({ unread: true, attention: [item('mention', { unread: false })] });
      const unreadItem = makeThread({ unread: false, attention: [item('mention', { unread: true })] });

      expect(select([readItem, unreadItem], { nav: { kind: 'attention' }, filters: { ...NO_FILTERS, readStates: ['unread'] } })).toEqual([`${unreadItem.id}:mention`]);
    });

    it('should keep only items that name a chosen team, leaving out items that name none', () => {
      const frontend = makeThread({ attention: [item('team-mention', { teams: ['acme/frontend'] })] });
      const both = makeThread({ attention: [item('team-mention', { teams: ['acme/design', 'acme/platform'] })] });
      const other = makeThread({ attention: [item('team-mention', { teams: ['acme/design'] })] });
      const unknown = makeThread({ attention: [item('team-mention')] });

      const keys = select([frontend, both, other, unknown], { nav: { kind: 'attention', category: 'team-mention' }, filters: { ...NO_FILTERS, teams: ['acme/frontend', 'acme/platform'] } });

      expect(keys.sort()).toEqual([`${frontend.id}:team-mention`, `${both.id}:team-mention`].sort());
    });
  });

  describe('teamsInList', () => {
    it("should list each team of the open team list's items once, sorted, leaving out Done threads", () => {
      const threads = [
        makeThread({ attention: [item('team-mention', { teams: ['acme/platform', 'acme/frontend'] })] }),
        makeThread({ attention: [item('team-mention', { teams: ['acme/frontend'] }), item('team-review-requested', { teams: ['acme/reviewers'] })] }),
        makeThread({ isDone: true, attention: [item('team-mention', { teams: ['acme/archived'] })] }),
      ];

      expect(teamsInList(threads, { kind: 'attention', category: 'team-mention' })).toEqual(['acme/frontend', 'acme/platform']);
      expect(teamsInList(threads, { kind: 'attention', category: 'team-review-requested' })).toEqual(['acme/reviewers']);
    });
  });

  it('should include Done threads in Bookmarked, one item per thread', () => {
    const done = makeThread({ bookmarked: true, isDone: true });
    const open = makeThread({ bookmarked: true, attention: [item('mention'), item('assign')] });
    const other = makeThread();

    expect(select([done, open, other], { nav: { kind: 'bookmarked' } })).toEqual([done.id, open.id]);
  });

  describe('repo views', () => {
    it('should list every non-Done thread whose home is the repo', () => {
      const inRepo = makeThread();
      const withEvent = makeThread({ attention: [item('mention')], activityAt: '2026-01-02T00:00:00Z' });
      const otherRepo = makeThread({ repoFullName: 'acme/api', repoName: 'api' });
      const done = makeThread({ isDone: true });

      expect(select([inRepo, withEvent, otherRepo, done], { nav: { kind: 'repo', repo: 'acme/web' } })).toEqual([withEvent.id, inRepo.id]);
    });

    it('should leave out threads lifted to Need attention, Your PRs, and Your issues', () => {
      const approval = makeThread({ attention: [item('approval-requested')] });
      const authoredPr = makeThread({ subjectType: 'PullRequest', isAuthor: true });
      const authoredIssue = makeThread({ isAuthor: true });

      expect(select([approval, authoredPr, authoredIssue], { nav: { kind: 'repo', repo: 'acme/web' } })).toEqual([]);
    });
  });

  describe('authored views', () => {
    const pr = (overrides: Partial<Thread> = {}) => makeThread({ subjectType: 'PullRequest', isAuthor: true, subjectState: 'open', ...overrides });
    const issue = (overrides: Partial<Thread> = {}) => makeThread({ subjectType: 'Issue', isAuthor: true, subjectState: 'open', ...overrides });

    it('should list authored threads of the subject, read or unread, and nothing else', () => {
      const unread = pr();
      const read = pr({ unread: false });
      const notAuthor = pr({ isAuthor: false });
      const done = pr({ isDone: true });
      const lifted = pr({ attention: [item('security-alert')] });
      const anIssue = issue();

      expect(select([unread, read, notAuthor, done, lifted, anIssue], { nav: { kind: 'authored', subject: 'pr' } })).toEqual([unread.id, read.id]);
      expect(select([unread, anIssue], { nav: { kind: 'authored', subject: 'issue' } })).toEqual([anIssue.id]);
    });

    it('should count a thread whose state is not checked yet as Open', () => {
      const unchecked = pr({ subjectState: null });
      const merged = pr({ subjectState: 'merged' });

      expect(select([unchecked, merged], { nav: { kind: 'authored', subject: 'pr' }, filters: { types: [], statuses: ['open'], checks: [], authors: [], readStates: [], teams: [], reminders: [] } })).toEqual([unchecked.id]);
    });

    it.each<['pr' | 'issue', StatusFilter[], string[]]>([
      ['pr', [], ['open', 'draft', 'merged', 'closed']],
      ['pr', ['open'], ['open']],
      ['pr', ['draft'], ['draft']],
      ['pr', ['merged'], ['merged']],
      ['pr', ['closed'], ['closed']],
      ['pr', ['open', 'draft'], ['open', 'draft']],
      ['issue', [], ['open', 'draft', 'completed', 'notPlanned', 'duplicate', 'noReason']],
      ['issue', ['open'], ['open']],
      ['issue', ['draft'], ['draft']],
      ['issue', ['completed'], ['completed']],
      ['issue', ['closed'], ['notPlanned', 'duplicate', 'noReason']],
    ])('should filter %s threads by the statuses %j', (subject, statuses, expected) => {
      const byName: Record<string, Thread> =
        subject === 'pr'
          ? { open: pr(), draft: pr({ isDraft: true }), merged: pr({ subjectState: 'merged' }), closed: pr({ subjectState: 'closed' }) }
          : {
              open: issue(),
              draft: issue({ isDraft: true }),
              completed: issue({ subjectState: 'closed', closeReason: 'completed' }),
              notPlanned: issue({ subjectState: 'closed', closeReason: 'not-planned' }),
              duplicate: issue({ subjectState: 'closed', closeReason: 'duplicate' }),
              noReason: issue({ subjectState: 'closed', closeReason: null }),
            };

      const keys = select(Object.values(byName), { nav: { kind: 'authored', subject }, filters: { types: [], statuses, checks: [], authors: [], readStates: [], teams: [], reminders: [] } });

      expect([...keys].sort()).toEqual(expected.map((name) => byName[name].id).sort());
    });
  });

  describe('type and status filters', () => {
    const openPr = () => makeThread({ subjectType: 'PullRequest', subjectState: 'open' });
    const draftPr = () => makeThread({ subjectType: 'PullRequest', subjectState: 'open', isDraft: true });
    const openIssue = () => makeThread({ subjectType: 'Issue', subjectState: 'open' });
    const discussion = () => makeThread({ subjectType: 'Discussion' });

    it.each<[string, Parameters<typeof selectItems>[1]['filters'], string[]]>([
      ['no filter', { types: [], statuses: [], checks: [], authors: [], readStates: [], teams: [], reminders: [] }, ['pr', 'draft', 'issue', 'discussion', 'release']],
      ['one type', { types: ['pull-request'], statuses: [], checks: [], authors: [], readStates: [], teams: [], reminders: [] }, ['pr', 'draft']],
      ['two types', { types: ['issue', 'other'], statuses: [], checks: [], authors: [], readStates: [], teams: [], reminders: [] }, ['issue', 'discussion', 'release']],
      ['a status, which leaves out subjects without one', { types: [], statuses: ['open'], checks: [], authors: [], readStates: [], teams: [], reminders: [] }, ['pr', 'issue']],
      ['a type and a status together', { types: ['pull-request'], statuses: ['draft'], checks: [], authors: [], readStates: [], teams: [], reminders: [] }, ['draft']],
      ['a status no subject of the type can have', { types: ['other'], statuses: ['open'], checks: [], authors: [], readStates: [], teams: [], reminders: [] }, []],
    ])('should narrow a repository to %s', (_, filters, expected) => {
      const byName: Record<string, Thread> = { pr: openPr(), draft: draftPr(), issue: openIssue(), discussion: discussion(), release: makeThread({ subjectType: 'Release' }) };

      const keys = select(Object.values(byName), { nav: { kind: 'repo', repo: 'acme/web' }, filters });

      expect([...keys].sort()).toEqual(expected.map((name) => byName[name].id).sort());
    });

    it.each<[string, ThreadCheckStatus[], string[]]>([
      ['Failing', ['failing'], ['failing']],
      ['Running', ['running'], ['running']],
      ['Passing', ['passing'], ['passing']],
      ['Failing and Running', ['failing', 'running'], ['failing', 'running']],
    ])('should narrow a list to the checks %s, and leave out a thread that shows no status', (_, checks, expected) => {
      const byName: Record<string, Thread> = {
        failing: makeThread({ checkStatus: 'failing' }),
        running: makeThread({ checkStatus: 'running' }),
        passing: makeThread({ checkStatus: 'passing' }),
        none: makeThread({ checkStatus: null }),
        done: makeThread({ checkStatus: 'failing', isDone: true }),
      };
      const threads = Object.values(byName).map((thread) => ({ ...thread, bookmarked: true }));

      const keys = select(threads, { nav: { kind: 'bookmarked' }, filters: { ...NO_FILTERS, checks } });

      expect([...keys].sort()).toEqual(expected.map((name) => byName[name].id).sort());
    });

    it.each<[string, Parameters<typeof selectItems>[1]['filters'], string[]]>([
      ['Bots', { ...NO_FILTERS, authors: ['bot'] }, ['botPr', 'botIssue']],
      ['People', { ...NO_FILTERS, authors: ['people'] }, ['humanPr', 'release', 'uncheckedPr']],
      ['People and Bots', { ...NO_FILTERS, authors: ['people', 'bot'] }, ['botPr', 'botIssue', 'humanPr', 'release', 'uncheckedPr']],
      ['Bots and Pull requests', { ...NO_FILTERS, types: ['pull-request'], authors: ['bot'] }, ['botPr']],
    ])('should narrow a repository to the authors %s', (_, filters, expected) => {
      const byName: Record<string, Thread> = {
        botPr: makeThread({ subjectType: 'PullRequest', subjectState: 'open', openedByBot: true }),
        botIssue: makeThread({ subjectType: 'Issue', subjectState: 'open', openedByBot: true }),
        humanPr: makeThread({ subjectType: 'PullRequest', subjectState: 'open' }),
        release: makeThread({ subjectType: 'Release' }),
        uncheckedPr: makeThread({ subjectType: 'PullRequest', subjectState: null }),
      };

      const keys = select(Object.values(byName), { nav: { kind: 'repo', repo: 'acme/web' }, filters });

      expect([...keys].sort()).toEqual(expected.map((name) => byName[name].id).sort());
    });

    it('should filter attention items by whether a bot opened their thread', () => {
      const botMention = makeThread({ openedByBot: true, attention: [item('mention')] });
      const humanMention = makeThread({ attention: [item('mention')] });

      expect(select([botMention, humanMention], { nav: { kind: 'attention' }, filters: { ...NO_FILTERS, authors: ['bot'] } })).toEqual([`${botMention.id}:mention`]);
      expect(select([botMention, humanMention], { nav: { kind: 'attention' }, filters: { ...NO_FILTERS, authors: ['people'] } })).toEqual([`${humanMention.id}:mention`]);
    });

    it('should filter Inbox items by their thread', () => {
      const mentionedPr = makeThread({ subjectType: 'PullRequest', subjectState: 'open', attention: [item('mention')] });
      const mentionedIssue = makeThread({ subjectType: 'Issue', subjectState: 'open', attention: [item('mention')] });

      expect(select([mentionedPr, mentionedIssue], { filters: { types: ['pull-request'], statuses: [], checks: [], authors: [], readStates: [], teams: [], reminders: [] } })).toEqual([mentionedPr.id]);
      expect(select([mentionedPr, mentionedIssue], { nav: { kind: 'attention' }, filters: { types: ['issue'], statuses: [], checks: [], authors: [], readStates: [], teams: [], reminders: [] } })).toEqual([`${mentionedIssue.id}:mention`]);
    });

    it('should filter a search of all repositories', () => {
      const pr = makeThread({ subjectType: 'PullRequest', title: 'Fix login', repoFullName: 'acme/api' });
      const anIssue = makeThread({ subjectType: 'Issue', title: 'Fix login', repoFullName: 'acme/docs' });

      expect(select([pr, anIssue], { query: 'login', scope: 'all', filters: { types: ['issue'], statuses: [], checks: [], authors: [], readStates: [], teams: [], reminders: [] } })).toEqual([anIssue.id]);
    });
  });

  it.each<[ReadFilter[], string[]]>([
    [[], ['unread', 'read']],
    [['unread'], ['unread']],
    [['read'], ['read']],
    [
      ['read', 'unread'],
      ['unread', 'read'],
    ],
  ])('should narrow a repository to the read states %j', (readStates, expected) => {
    const byName: Record<string, Thread> = { unread: makeThread(), read: makeThread({ unread: false }) };

    const keys = select(Object.values(byName), { nav: { kind: 'repo', repo: 'acme/web' }, filters: { ...NO_FILTERS, readStates } });

    expect([...keys].sort()).toEqual(expected.map((name) => byName[name].id).sort());
  });

  it('should match every query term against the title ignoring case', () => {
    const both = makeThread({ title: 'Fix the Login BUG' });
    const one = makeThread({ title: 'Fix the layout' });

    expect(select([both, one], { nav: { kind: 'repo', repo: 'acme/web' }, query: '  bug   FIX ' })).toEqual([both.id]);
    const matching = makeThread({ title: 'Fix a', attention: [item('mention')] });
    const other = makeThread({ title: 'Other', attention: [item('mention')] });
    expect(select([matching, other], { nav: { kind: 'attention' }, query: 'fix' })).toEqual([`${matching.id}:mention`]);
  });

  it.each([
    ['a bare number', '71865', ['numbered']],
    ['a number with #', '#71865', ['numbered']],
    ['a partial number', '#7186', []],
    ['a number and a title word', '71865 fix', ['numbered']],
    ['a number in a title', '2008', ['titled']],
  ])('should match %s against the thread number or title', (_label, query, expected) => {
    const numbered = makeThread({ id: 'numbered', title: 'Fix the client', number: 71865 });
    const titled = makeThread({ id: 'titled', title: 'Update to v7.0.2008', number: 71864 });
    const unnumbered = makeThread({ id: 'none', title: 'Release', number: null });

    expect(select([numbered, titled, unnumbered], { nav: { kind: 'repo', repo: 'acme/web' }, query })).toEqual(expected);
  });

  it('should search every non-Done thread once when scope is all, ignoring nav', () => {
    const inView = makeThread({ title: 'fix a' });
    const elsewhere = makeThread({ title: 'fix b', orgLogin: 'beta', repoFullName: 'beta/x' });
    const attentionOnly = makeThread({ title: 'fix c', orgLogin: 'gamma', attention: [item('approval-requested'), item('mention')] });
    const done = makeThread({ title: 'fix d', isDone: true });
    const options = { query: 'fix', scope: 'all' as const };

    expect(select([inView, elsewhere, attentionOnly, done], { ...options, nav: { kind: 'attention' } })).toEqual([inView.id, elsewhere.id, attentionOnly.id]);
    expect(select([inView, elsewhere, attentionOnly, done], { ...options, nav: { kind: 'inbox' } })).toEqual([inView.id, elsewhere.id, attentionOnly.id]);
  });

  it('should ignore scope all when the query is empty', () => {
    expect(select([makeThread()], { nav: { kind: 'attention' }, scope: 'all', query: ' ' })).toEqual([]);
  });

  it('should sort threads by activityAt descending, not updatedAt, without mutating the input', () => {
    const old = makeThread({ activityAt: '2026-01-01T00:00:00Z', updatedAt: '2026-04-01T00:00:00Z' });
    const newest = makeThread({ activityAt: '2026-03-01T00:00:00Z', updatedAt: '2026-03-01T00:00:00Z' });
    const mid = makeThread({ activityAt: '2026-02-01T00:00:00Z', updatedAt: '2026-02-01T00:00:00Z' });
    const input = [old, newest, mid];

    expect(select(input, { nav: { kind: 'repo', repo: 'acme/web' } })).toEqual([newest.id, mid.id, old.id]);
    expect(input).toEqual([old, newest, mid]);
  });
});

describe('the Done list', () => {
  const done: NavKey = { kind: 'done' };
  const finished = () => [makeThread({ id: 'older', isDone: true, unread: false }), makeThread({ id: 'newer', isDone: true, unread: false, activityAt: '2026-02-01T00:00:00Z' })];

  it('should list the Done threads newest first, which Inbox leaves out', () => {
    const threads = [...finished(), makeThread({ id: 'open' })];

    expect(select(threads, { nav: done })).toEqual(['newer', 'older']);
    expect(select(threads)).toEqual(['open']);
  });

  it.each<[string, Partial<ListFilters>, string[]]>([
    ['a Read and a check filter carried over, which are hidden there', { readStates: ['unread'], checks: ['failing'] }, ['newer', 'older']],
    ['a Type filter', { types: ['pull-request'] }, []],
    ['an Author filter', { authors: ['bot'] }, []],
    ['a Status filter', { statuses: ['merged'] }, []],
  ])('should apply only the filters it shows, given %s', (_name, filters, expected) => {
    expect(select(finished(), { nav: done, filters: { ...NO_FILTERS, ...filters } })).toEqual(expected);
  });
});

describe('the Reminders list', () => {
  const reminders: NavKey = { kind: 'reminders' };
  const due = (dueAt: string) => ({ dueAt, isDue: true, leavesAt: null });
  const upcoming = (dueAt: string) => ({ dueAt, isDue: false, leavesAt: null });
  const opened = (leavesAt: string) => ({ dueAt: '2026-01-01T09:00:00Z', isDue: false, leavesAt });

  it('should put due first, the latest on top, then upcoming, the soonest on top, then opened, the last to leave on top', () => {
    const threads = [
      makeThread({ id: 'openedSoon', reminder: opened('2026-01-05T09:00:00Z'), activityAt: '2026-03-01T00:00:00Z' }),
      makeThread({ id: 'upcomingLate', reminder: upcoming('2026-02-09T09:00:00Z') }),
      makeThread({ id: 'dueEarly', reminder: due('2026-01-01T09:00:00Z') }),
      makeThread({ id: 'openedLate', reminder: opened('2026-01-08T09:00:00Z') }),
      makeThread({ id: 'upcomingSoon', reminder: upcoming('2026-02-02T09:00:00Z') }),
      makeThread({ id: 'dueLate', reminder: due('2026-01-03T09:00:00Z') }),
    ];

    expect(select(threads, { nav: reminders })).toEqual(['dueLate', 'dueEarly', 'upcomingSoon', 'upcomingLate', 'openedLate', 'openedSoon']);
  });

  it('should list a Done thread that has only a reminder in Reminders and in no other list', () => {
    const done = makeThread({ isDone: true, reminder: upcoming('2026-02-02T09:00:00Z') });
    const without = makeThread();

    expect(select([done, without], { nav: reminders })).toEqual([done.id]);
    for (const nav of [{ kind: 'inbox' }, { kind: 'bookmarked' }, { kind: 'repo', repo: 'acme/web' }] satisfies NavKey[]) {
      expect(select([done], { nav })).toEqual([]);
    }
  });

  const byName = () => [
    makeThread({ id: 'duePr', subjectType: 'PullRequest', unread: false, openedByBot: true, reminder: due('2026-01-01T09:00:00Z') }),
    makeThread({ id: 'upcomingIssue', reminder: upcoming('2026-02-02T09:00:00Z') }),
    makeThread({ id: 'openedIssue', reminder: opened('2026-01-08T09:00:00Z') }),
  ];

  it.each<[string, Partial<ListFilters>, string[]]>([
    ['Upcoming', { reminders: ['upcoming'] }, ['upcomingIssue']],
    ['Past', { reminders: ['past'] }, ['duePr', 'openedIssue']],
    ['Issues and Past', { types: ['issue'], reminders: ['past'] }, ['openedIssue']],
    ['an Unread, a status, a check, and an author filter, which are hidden there', { readStates: ['unread'], statuses: ['merged'], checks: ['failing'], authors: ['people'] }, ['duePr', 'upcomingIssue', 'openedIssue']],
  ])('should filter by %s', (_name, filters, expected) => {
    expect(select(byName(), { nav: reminders, filters: { ...NO_FILTERS, ...filters } })).toEqual(expected);
  });

  it('should give the normal result and order, narrowed by type only, when searching all repositories from Reminders', () => {
    const older = makeThread({ title: 'fix a', unread: false, reminder: due('2026-01-01T09:00:00Z') });
    const newer = makeThread({ title: 'fix b', activityAt: '2026-03-01T00:00:00Z' });
    const pr = makeThread({ title: 'fix c', subjectType: 'PullRequest' });
    const done = makeThread({ title: 'fix d', isDone: true, reminder: due('2026-01-01T09:00:00Z') });
    const filters: ListFilters = { ...NO_FILTERS, types: ['issue'], readStates: ['unread'], reminders: ['past'] };

    expect(select([older, newer, pr, done], { nav: reminders, filters, query: 'fix', scope: 'all' })).toEqual([newer.id, older.id]);
  });

  it('should ignore the Reminder filter in other lists', () => {
    const thread = makeThread();

    expect(select([thread], { filters: { ...NO_FILTERS, reminders: ['past'] } })).toEqual([thread.id]);
  });
});

describe('list item keys', () => {
  it('should build and parse thread keys and attention item keys', () => {
    expect(itemKey({ rowKey: '12' }, null)).toBe('12');
    expect(itemKey({ rowKey: '12' }, 'team-mention')).toBe('12:team-mention');
    expect(parseItemKey('12')).toEqual({ rowKey: '12', category: null });
    expect(parseItemKey('12:team-mention')).toEqual({ rowKey: '12', category: 'team-mention' });
  });

  it('should fail on an unknown category', () => {
    expect(() => parseItemKey('12:nope')).toThrow();
  });

  it('should resolve a key to its thread and attention item, or null once either is gone', () => {
    const thread = makeThread({ attention: [item('mention')] });

    expect(resolveItem([thread], thread.id)?.attention).toBeNull();
    expect(resolveItem([thread], `${thread.id}:mention`)?.attention?.category).toBe('mention');
    expect(resolveItem([thread], `${thread.id}:assign`)).toBeNull();
    expect(resolveItem([], thread.id)).toBeNull();
  });
});

describe('showsRepoName', () => {
  const cases: [string, NavKey, 'view' | 'all', string, boolean][] = [
    ['attention', { kind: 'attention' }, 'view', '', true],
    ['bookmarked', { kind: 'bookmarked' }, 'view', '', true],
    ['repo', { kind: 'repo', repo: 'acme/web' }, 'view', '', false],
    ['authored', { kind: 'authored', subject: 'pr' }, 'view', '', true],
    ['Inbox', { kind: 'inbox' }, 'view', '', true],
    ['a repo with an all-scope query', { kind: 'repo', repo: 'acme/web' }, 'all', 'fix', true],
    ['a repo with an all-scope blank query', { kind: 'repo', repo: 'acme/web' }, 'all', '  ', false],
  ];

  it.each(cases)('should return the expected value for %s', (_label, nav, scope, query, expected) => {
    expect(showsRepoName(nav, scope, query)).toBe(expected);
  });
});

describe('listNoun', () => {
  const cases: [string, NavKey, 'view' | 'all', string, 'item' | 'thread'][] = [
    ['Need attention', { kind: 'attention' }, 'view', '', 'item'],
    ['an attention category', { kind: 'attention', category: 'mention' }, 'view', '', 'item'],
    ['a search within Need attention', { kind: 'attention' }, 'view', 'fix', 'item'],
    ['a search of all repositories from Need attention', { kind: 'attention' }, 'all', 'fix', 'thread'],
    ['Bookmarked', { kind: 'bookmarked' }, 'view', '', 'thread'],
    ['Your PRs', { kind: 'authored', subject: 'pr' }, 'view', '', 'thread'],
    ['a repo', { kind: 'repo', repo: 'acme/web' }, 'view', '', 'thread'],
    ['Inbox', { kind: 'inbox' }, 'view', '', 'thread'],
    ['a search of all repositories from Inbox', { kind: 'inbox' }, 'all', 'fix', 'thread'],
  ];

  it.each(cases)('should name entries for %s', (_label, nav, scope, query, expected) => {
    expect(listNoun(nav, scope, query)).toBe(expected);
  });
});
