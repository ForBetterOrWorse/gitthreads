import { assertChangelogShape, checkGraphql, findWatchedChanges } from './api-watch-graphql.mjs';

const watch = {
  checkedThrough: '2026-01-10',
  schemaNames: ['PullRequestTimelineItemsItemType', 'PullRequestTimelineItems', 'IssueTimelineItems'],
  upcomingNames: ['Team'],
};

function entry(date: string, lists: { schemaChanges?: string[]; upcomingChanges?: string[] }) {
  const group = (changes: string[] = []) => (changes.length > 0 ? [{ title: 'Changes', changes }] : []);
  return {
    date,
    schemaChanges: group(lists.schemaChanges),
    previewChanges: [],
    upcomingChanges: group(lists.upcomingChanges),
  };
}

const find = (changelog: ReturnType<typeof entry>[], overrides = {}) => findWatchedChanges(changelog, { ...watch, ...overrides });

describe('findWatchedChanges', () => {
  it('should match a watched name that is the whole text of a code element in schemaChanges', () => {
    const change = '<p>Member <code>AddedToStackEvent</code> was added to Union type <code>PullRequestTimelineItems</code></p>';
    expect(find([entry('2026-02-01', { schemaChanges: [change] })])).toEqual([{ date: '2026-02-01', list: 'schemaChanges', change }]);
  });

  it('should match an upcomingNames type in the Type.field shape in upcomingChanges', () => {
    const change = 'On member <code>Team.viewerCanSubscribe</code>:<code>viewerCanSubscribe</code> will be removed.';
    expect(find([entry('2026-02-01', { upcomingChanges: [change] })])).toEqual([{ date: '2026-02-01', list: 'upcomingChanges', change }]);
  });

  it('should ignore an upcomingNames type in schemaChanges', () => {
    const change = 'Field <code>viewerCanSubscribe</code> was added to object type <code>Team</code>';
    expect(find([entry('2026-02-01', { schemaChanges: [change] })])).toEqual([]);
  });

  it('should ignore an entry dated on or before checkedThrough and keep the day after', () => {
    const change = 'Member <code>X</code> was added to Union type <code>IssueTimelineItems</code>';
    const changelog = [entry('2026-01-11', { schemaChanges: [change] }), entry('2026-01-10', { schemaChanges: [change] }), entry('2026-01-09', { schemaChanges: [change] })];
    expect(find(changelog).map((hit) => hit.date)).toEqual(['2026-01-11']);
  });

  it('should ignore a watched name that appears only in prose outside a code element', () => {
    const change = 'The IssueTimelineItems union is unchanged but <code>Other</code> was renamed';
    expect(find([entry('2026-02-01', { schemaChanges: [change] })])).toEqual([]);
  });

  it('should match an added and a removed enum value in the malformed shape', () => {
    const added = "Enum value 'ARCHIVED_EVENT<code>was added to enum</code>PullRequestTimelineItemsItemType'";
    const removed = "Enum value 'OLD_EVENT<code>was removed from enum</code>PullRequestTimelineItemsItemType'";
    const hits = find([entry('2026-02-01', { schemaChanges: [added, removed] })]);
    expect(hits.map((hit) => hit.change)).toEqual([added, removed]);
  });

  it('should match a union member in the malformed shape', () => {
    const change = "Member 'AddedToProjectV2Event<code>was added to Union type</code>IssueTimelineItems'";
    expect(find([entry('2026-02-01', { schemaChanges: [change] })])).toHaveLength(1);
  });

  it('should not match a name that only starts with a watched name', () => {
    const changes = ['Enum value <code>X</code> was added to enum <code>IssueTimelineItemsItemType</code>', "Enum value 'X<code>was added to enum</code>IssueTimelineItemsItemType'"];
    expect(find([entry('2026-02-01', { schemaChanges: changes })])).toEqual([]);
  });
});

describe('assertChangelogShape', () => {
  it('should reject a non-array', () => {
    expect(() => assertChangelogShape({ date: '2026-02-01' })).toThrow('not an array');
  });

  it('should reject an entry missing a change list', () => {
    const broken: Record<string, unknown> = { ...entry('2026-02-01', {}) };
    delete broken.upcomingChanges;
    expect(() => assertChangelogShape([broken])).toThrow('upcomingChanges');
  });

  it('should accept a well-formed changelog', () => {
    expect(() => assertChangelogShape([entry('2026-02-01', {})])).not.toThrow();
  });
});

describe('checkGraphql', () => {
  const changelogUrl = 'https://raw.githubusercontent.com/github/docs/main/src/graphql/data/fpt/changelog.json';
  const respond = (body: unknown, status = 200) =>
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(body), { status }))
    );

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('should report the hits and the newest entry date when a watched type changed', async () => {
    const change = 'Member <code>X</code> was added to Union type <code>IssueTimelineItems</code>';
    respond([entry('2026-02-01', { schemaChanges: [change] }), entry('2026-01-05', {})]);
    expect(await checkGraphql(watch)).toEqual({ status: 'changed', checkedThrough: '2026-01-10', newest: '2026-02-01', hits: [{ date: '2026-02-01', list: 'schemaChanges', change }] });
  });

  it('should be unchanged when nothing after checkedThrough touches a watched type', async () => {
    respond([entry('2026-02-01', { schemaChanges: ['Field <code>x</code> was added to object type <code>Other</code>'] })]);
    expect(await checkGraphql(watch)).toEqual({ status: 'unchanged', checkedThrough: '2026-01-10', newest: '2026-02-01' });
  });

  it('should be unreadable, naming the URL, when the changelog returns an HTTP error', async () => {
    respond({}, 500);
    expect(await checkGraphql(watch)).toEqual({ status: 'unreadable', url: changelogUrl, error: `Fetching ${changelogUrl} returned HTTP 500.` });
  });

  it('should be unreadable when the changelog was reshaped', async () => {
    respond({ entries: [] });
    expect(await checkGraphql(watch)).toMatchObject({ status: 'unreadable', url: changelogUrl, error: 'Changelog JSON is not an array.' });
  });
});
