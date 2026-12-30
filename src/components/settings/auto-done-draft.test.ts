import { describe, expect, it } from 'vitest';
import type { AutoDoneFilterConditions } from '../../ipc/bindings/AutoDoneFilterConditions';
import fixture from '../../test/auto-done-rules-fixture.json';
import { describeDraft, describeMatches, draftFromConditions, draftProblems, emptyRow, isComplete, repositoryId, typedLogin, type DraftField, type DraftRow, type StillShown } from './auto-done-draft';

const complete = (document: unknown) => isComplete(draftProblems(draftFromConditions(document as AutoDoneFilterConditions)));

function draft(authors: string[], ...rows: [DraftField, ...string[]][]): DraftRow[] {
  return [{ ...emptyRow(0, 'author'), values: authors.map((author) => (author.includes(':') ? author : `group:${author}`)) }, ...rows.map(([field, ...values], index) => ({ ...emptyRow(index + 1, field), values }))];
}

const BOTH: [DraftField, ...string[]] = ['type', 'issue', 'pull-request'];
const HIDDEN = 'Saving this rule only affects later matches, which are marked as done on GitHub and hidden in GitThreads';
const BRANCH = 'Your merged pull requests are hidden only after their branch is deleted.';
const PR_REASONS = 'mention you, request your review, or are assigned to you';
const ISSUE_REASONS = 'mention you or are assigned to you';
const onlyOpen = (noun: string, reasons: string) => ({ open: `This rule won't mark ${noun} as done if they ${reasons}`, ended: null });
const onlyEnded = (noun: string) => ({ open: null, ended: `This rule won't mark ${noun} as done while they're listed in` });
const openAnd = (ended: string, noun: string, reasons: string) => ({ open: `Open ${noun} that ${reasons}`, ended: `${ended} ones still listed in` });

describe('the Auto-done rule draft', () => {
  it('should agree with the core on which rules are complete', () => {
    expect(fixture.valid.filter((document) => !complete(document))).toEqual([]);
    expect(fixture.refused.filter(complete)).toEqual([]);
  });

  it('should open a saved rule with its type and author first', () => {
    const { conditions } = fixture.valid[0];
    const rows = draftFromConditions({ match: 'all', conditions: [...conditions].reverse() } as AutoDoneFilterConditions);
    expect(rows.map((row) => row.field)).toEqual(['type', 'author', 'label']);
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
  });

  it.each<[string, DraftRow[], string, StillShown]>([
    ['new pull requests', draft(['people'], ['type', 'pull-request'], ['status', 'new']), `${HIDDEN} until a person comments or reviews.`, onlyOpen('pull requests', PR_REASONS)],
    ['new issues', draft(['people'], ['type', 'issue'], ['status', 'new']), `${HIDDEN} until a person comments.`, onlyOpen('issues', ISSUE_REASONS)],
    ['merged, which only pull requests are', draft(['bots'], BOTH, ['status', 'merged']), `${HIDDEN}.`, onlyEnded('pull requests')],
    ['your merged', draft(['you'], BOTH, ['status', 'merged']), `${HIDDEN} after their branch is deleted.`, onlyEnded('pull requests')],
    ['your merged and closed', draft(['you'], ['type', 'pull-request'], ['status', 'closed', 'merged']), `${HIDDEN}. ${BRANCH}`, onlyEnded('pull requests')],
    ['your open', draft(['you'], ['type', 'pull-request'], ['status', 'open']), `${HIDDEN}.`, onlyOpen('pull requests', ISSUE_REASONS)],
    ['three statuses of both types', draft(['people'], BOTH, ['status', 'new', 'open', 'closed']), `${HIDDEN}.`, openAnd('Closed', 'issues and pull requests', PR_REASONS)],
    ['new and closed issues', draft(['people'], ['type', 'issue'], ['status', 'new', 'closed']), `${HIDDEN}. Newly opened matches come back when a person comments.`, openAnd('Closed', 'issues', ISSUE_REASONS)],
    ['your new and merged', draft(['you', 'people'], ['type', 'pull-request'], ['status', 'new', 'merged']), `${HIDDEN}. Newly opened matches come back when a person comments or reviews. ${BRANCH}`, openAnd('Merged', 'pull requests', PR_REASONS)],
    ['any status, you among the authors', draft(['you', 'bots'], BOTH, ['label', 'label:stale']), `${HIDDEN}. ${BRANCH}`, openAnd('Merged or closed', 'issues and pull requests', PR_REASONS)],
    ['every state chosen', draft(['people'], ['type', 'pull-request'], ['status', 'new', 'open', 'draft', 'merged', 'closed']), `${HIDDEN}.`, openAnd('Merged or closed', 'pull requests', PR_REASONS)],
    ['closed of both types', draft(['people'], BOTH, ['status', 'closed']), `${HIDDEN}.`, onlyEnded('issues and pull requests')],
  ])('should describe %s', (_, rows, effect, stillShown) => {
    expect(describeDraft(rows)).toEqual({ effect, stillShown });
  });

  it.each<[number, DraftRow[], string]>([
    [12, draft(['people'], ['type', 'pull-request']), 'Matches 12 pull requests in your GitThreads inbox.'],
    [1, draft(['people'], BOTH, ['status', 'merged']), 'Matches 1 pull request in your GitThreads inbox.'],
    [1, draft(['people'], BOTH, ['label', 'label:a']), 'Matches 1 issue or pull request in your GitThreads inbox.'],
    [0, draft(['people'], ['type', 'issue']), 'Matches no issues in your GitThreads inbox.'],
  ])('should word %i matches', (count, rows, line) => {
    expect(describeMatches(rows, count)).toBe(line);
  });
});

describe('a typed name', () => {
  it.each([
    ['Acme/Web.js', 'repo:acme/web.js'],
    [' acme ', 'owner:acme'],
    ['acme/', null],
    ['a/b/c', null],
    ['..', null],
    ['acme/.', null],
    ['my repo', null],
  ])('should read %j as a repository only when the core accepts it', (typed, id) => {
    expect(repositoryId(typed)).toBe(id);
  });

  it.each([
    [' Renovate ', { login: 'renovate', person: true, bot: true }],
    ['Renovate[bot]', { login: 'renovate', person: false, bot: true }],
    ['mona_corp', { login: 'mona_corp', person: true, bot: false }],
    ['mona_corp[bot]', null],
    ['a b', null],
    ['[bot]', null],
  ])('should read %j as the logins the core accepts', (typed, login) => {
    expect(typedLogin(typed)).toEqual(login);
  });
});
