import { describe, expect, it } from 'vitest';
import type { AutoDoneFilterConditions } from '../../ipc/bindings/AutoDoneFilterConditions';
import fixture from '../../test/auto-done-rules-fixture.json';
import { describeDraft, describeMatches, draftFromConditions, draftProblems, emptyRow, isComplete, repositoryId, typedLogin, type DraftField, type DraftRow } from './auto-done-draft';

const complete = (document: unknown) => isComplete(draftProblems(draftFromConditions(document as AutoDoneFilterConditions)));

function draft(authors: string[], ...rows: [DraftField, ...string[]][]): DraftRow[] {
  return [{ ...emptyRow(0, 'author'), values: authors.map((author) => (author.includes(':') ? author : `group:${author}`)) }, ...rows.map(([field, ...values], index) => ({ ...emptyRow(index + 1, field), values }))];
}

const BOTH: [DraftField, ...string[]] = ['type', 'issue', 'pull-request'];
const HIDDEN = 'are marked as done on GitHub and hidden in GitThreads';
const BRANCH = 'Your merged pull requests are hidden only after their branch is deleted.';
const PR_OPEN = "You'll still see a pull request that mentions you, requests your review, or is assigned to you.";
const PR_ENDED = "You'll still see a pull request that mentions you.";
const BOTH_OPEN = "You'll still see an issue or pull request that mentions you, requests your review, or is assigned to you.";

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

  it.each<[string, DraftRow[], string, string]>([
    ['new pull requests', draft(['people'], ['type', 'pull-request'], ['status', 'new']), `New pull requests ${HIDDEN} until a person comments or reviews.`, PR_OPEN],
    ['new issues', draft(['people'], ['type', 'issue'], ['status', 'new']), `New issues ${HIDDEN} until a person comments.`, "You'll still see an issue that mentions you or is assigned to you."],
    ['merged, which only pull requests are', draft(['bots'], BOTH, ['status', 'merged']), `Merged pull requests ${HIDDEN}.`, PR_ENDED],
    ['your merged', draft(['you'], BOTH, ['status', 'merged']), `Your merged pull requests ${HIDDEN} after their branch is deleted.`, PR_ENDED],
    ['your merged and closed', draft(['you'], ['type', 'pull-request'], ['status', 'closed', 'merged']), `Your merged and closed pull requests ${HIDDEN}. ${BRANCH}`, PR_ENDED],
    ['your open', draft(['you'], ['type', 'pull-request'], ['status', 'open']), `Your open pull requests ${HIDDEN}.`, "You'll still see a pull request that mentions you or is assigned to you."],
    ['three statuses of both types', draft(['people'], BOTH, ['status', 'new', 'open', 'closed']), `New, open, and closed issues and pull requests ${HIDDEN}.`, BOTH_OPEN],
    ['new and closed issues', draft(['people'], ['type', 'issue'], ['status', 'new', 'closed']), `New and closed issues ${HIDDEN}. New ones come back when a person comments.`, "You'll still see an issue that mentions you or is assigned to you."],
    ['your new and merged', draft(['you', 'people'], ['type', 'pull-request'], ['status', 'new', 'merged']), `New and merged pull requests ${HIDDEN}. New ones come back when a person comments or reviews. ${BRANCH}`, PR_OPEN],
    ['any status, you among the authors', draft(['you', 'bots'], BOTH, ['label', 'label:stale']), `Matching issues and pull requests ${HIDDEN}. ${BRANCH}`, BOTH_OPEN],
    ['every state chosen', draft(['people'], ['type', 'pull-request'], ['status', 'open', 'draft', 'merged', 'closed']), `Matching pull requests ${HIDDEN}.`, PR_OPEN],
    ['closed of both types', draft(['people'], BOTH, ['status', 'closed']), `Closed issues and pull requests ${HIDDEN}.`, "You'll still see an issue or pull request that mentions you."],
  ])('should describe %s', (_, rows, effect, stillShown) => {
    expect(describeDraft(rows)).toEqual({ effect, stillShown });
  });

  it.each<[number, DraftRow[], string]>([
    [12, draft(['people'], ['type', 'pull-request']), "Matches 12 pull requests in GitThreads now. Saving this rule doesn't hide them."],
    [1, draft(['people'], BOTH, ['status', 'draft']), "Matches 1 pull request in GitThreads now. Saving this rule doesn't hide it."],
    [1, draft(['people'], BOTH, ['label', 'label:a']), "Matches 1 issue or pull request in GitThreads now. Saving this rule doesn't hide it."],
    [0, draft(['people'], ['type', 'issue']), 'Matches no issues in GitThreads now.'],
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
