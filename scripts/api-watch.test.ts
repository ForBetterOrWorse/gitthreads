import { applyUpdates, exitCodeFor, parseArgs, formatReport } from './api-watch.mjs';

type Status = 'unchanged' | 'changed' | 'unreadable';

const MOD_RS = 'use url::Url;\npub const API_VERSION: &str = "2026-03-10";\nconst USER_AGENT: &str = "GitThreads";\n';

const graphqlChanged = { status: 'changed' as const, checkedThrough: '2026-11-25', newest: '2026-12-01', hits: [{ date: '2026-12-01', list: 'schemaChanges' as const, change: 'Enum value <code>X</code> added' }] };
const graphqlUnchanged = { status: 'unchanged' as const, checkedThrough: '2026-11-25', newest: '2026-11-25' };
const restUnchanged = { status: 'unchanged' as const, version: '2026-03-10' };
const newSnapshot = { 'get /user': { exists: false as const } };
const restChanged = (newVersion: string | null) => ({ status: 'changed' as const, version: '2026-03-10', newVersion, differences: [], snapshot: newSnapshot });
const watch = { graphql: { checkedThrough: '2026-11-25', schemaNames: [], upcomingNames: [] }, rest: { operations: [], snapshot: {} } };

describe('exitCodeFor', () => {
  it.each<[Status, Status, number]>([
    ['unchanged', 'unchanged', 0],
    ['changed', 'unchanged', 2],
    ['unchanged', 'changed', 2],
    ['changed', 'changed', 2],
    ['changed', 'unreadable', 2],
    ['unreadable', 'changed', 2],
    ['unreadable', 'unchanged', 1],
    ['unchanged', 'unreadable', 1],
    ['unreadable', 'unreadable', 1],
  ])('should exit with the code for graphql %s and rest %s', (graphql, rest, code) => {
    expect(exitCodeFor([graphql, rest])).toBe(code);
  });
});

describe('parseArgs', () => {
  it('should read --write and --report with its file', () => {
    expect(parseArgs(['--write', '--report', 'report.md'])).toEqual({ write: true, reportPath: 'report.md' });
  });

  it('should default to no write and no report', () => {
    expect(parseArgs([])).toEqual({ write: false, reportPath: null });
  });

  it.each([[['--report']], [['--wirte']]])('should reject %j', (argv) => {
    expect(() => parseArgs(argv)).toThrow('Usage');
  });
});

describe('formatReport', () => {
  it('should print the REST, GraphQL, and handling sections in order', () => {
    expect(formatReport(graphqlChanged, restUnchanged)).toBe('## REST\nNo change. Version 2026-03-10, newest supported.\n\n## GraphQL\n- 2026-12-01 schemaChanges: Enum value X added\n\n## How to handle\nSee docs/api-notes.md, "API change watch".\n');
  });

  it('should point an unreadable source at the script of its own API', () => {
    const unreadable = { status: 'unreadable' as const, url: 'https://example.test/x.json', error: 'Boom.' };
    const text = formatReport(unreadable, unreadable);
    expect(text).toContain('## REST\n⚠️ Source unreadable: https://example.test/x.json\nBoom.\nUpdate the source path or shape check in scripts/api-watch-rest.mjs.');
    expect(text).toContain('## GraphQL\n⚠️ Source unreadable: https://example.test/x.json\nBoom.\nUpdate the source path or shape check in scripts/api-watch-graphql.mjs.');
  });
});

describe('applyUpdates', () => {
  it('should change nothing when both checks are unchanged or unreadable', () => {
    const unreadable = { status: 'unreadable' as const, url: 'u', error: 'e' };
    expect(applyUpdates({ watch, modRs: MOD_RS, graphql: graphqlUnchanged, rest: unreadable })).toEqual({ watch, modRs: MOD_RS });
  });

  it('should move only the GraphQL marker when only GraphQL changed', () => {
    const updated = applyUpdates({ watch, modRs: MOD_RS, graphql: graphqlChanged, rest: restUnchanged });
    expect(updated.watch).toEqual({ ...watch, graphql: { ...watch.graphql, checkedThrough: '2026-12-01' } });
    expect(updated.modRs).toBe(MOD_RS);
  });

  it('should record the new snapshot and leave the version when REST changed without a new version', () => {
    const updated = applyUpdates({ watch, modRs: MOD_RS, graphql: graphqlUnchanged, rest: restChanged(null) });
    expect(updated.watch).toEqual({ ...watch, rest: { ...watch.rest, snapshot: newSnapshot } });
    expect(updated.modRs).toBe(MOD_RS);
  });

  it('should rewrite only the version line for a new REST version', () => {
    const updated = applyUpdates({ watch, modRs: MOD_RS, graphql: graphqlUnchanged, rest: restChanged('2026-09-01') });
    expect(updated.modRs).toBe(MOD_RS.replace('2026-03-10', '2026-09-01'));
    expect(updated.watch.graphql).toEqual(watch.graphql);
  });
});
