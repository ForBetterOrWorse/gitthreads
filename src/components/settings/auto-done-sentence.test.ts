import { describe, expect, it } from 'vitest';
import type { AutoDoneFilterAuthorValue } from '../../ipc/bindings/AutoDoneFilterAuthorValue';
import type { AutoDoneFilterChoices } from '../../ipc/bindings/AutoDoneFilterChoices';
import type { AutoDoneFilterCondition } from '../../ipc/bindings/AutoDoneFilterCondition';
import { describeAutoDoneRule, sentenceText } from './auto-done-sentence';

const NO_CHOICES: AutoDoneFilterChoices = { labels: [], repositories: [], authors: [] };

function by(...values: AutoDoneFilterAuthorValue[]): AutoDoneFilterCondition {
  return { field: 'author', op: 'any', values };
}

const YOU = { group: 'you' } as const;
const PEOPLE = { group: 'people' } as const;
const BOTS = { group: 'bots' } as const;

const BOTH: AutoDoneFilterCondition = { field: 'type', op: 'any', values: ['issue', 'pull-request'] };

function describeRule(conditions: AutoDoneFilterCondition[], choices = NO_CHOICES) {
  return sentenceText(describeAutoDoneRule({ match: 'all', conditions }, choices));
}

describe('describeAutoDoneRule', () => {
  it.each<[string, AutoDoneFilterCondition[]]>([
    ['Pull request is merged, and author is Any bot', [by(BOTS), { field: 'type', op: 'any', values: ['pull-request'] }, { field: 'status', op: 'any', values: ['merged'] }]],
    ['Issue is closed, and author is Other people', [by(PEOPLE), { field: 'type', op: 'any', values: ['issue'] }, { field: 'status', op: 'any', values: ['closed'] }]],
    ['Pull request is merged or closed, and author is You', [by(YOU), { field: 'type', op: 'any', values: ['pull-request'] }, { field: 'status', op: 'any', values: ['merged', 'closed'] }]],
    ['Pull request is newly opened, and author is Other people or Any bot', [by(PEOPLE, BOTS), { field: 'type', op: 'any', values: ['pull-request'] }, { field: 'status', op: 'any', values: ['new'] }]],
    ['Issue or pull request is closed, and author is Any bot', [by(BOTS), { field: 'type', op: 'any', values: ['issue', 'pull-request'] }, { field: 'status', op: 'any', values: ['closed'] }]],
    ['Type is pull request, and author is Any bot', [by(BOTS), { field: 'type', op: 'any', values: ['pull-request'] }]],
    ['Issue or pull request is merged or closed, and author is Any bot', [by(BOTS), BOTH, { field: 'status', op: 'any', values: ['merged', 'closed'] }]],
    ['Type is issue or pull request, label is dependencies or stale, and author is Other people or Any bot', [by(PEOPLE, BOTS), BOTH, { field: 'label', op: 'any', values: ['dependencies', 'stale'] }]],
    ['Type is issue or pull request, label is bug, stale, or wip, and author is Other people', [by(PEOPLE), BOTH, { field: 'label', op: 'any', values: ['bug', 'stale', 'wip'] }]],
    ['Type is issue or pull request, label is bug, label is wip, and author is Other people', [by(PEOPLE), BOTH, { field: 'label', op: 'any', values: ['bug'] }, { field: 'label', op: 'any', values: ['wip'] }]],
    ["Issue or pull request is opened with responses, label isn't wip, and author is Other people", [by(PEOPLE), BOTH, { field: 'label', op: 'none', values: ['wip'] }, { field: 'status', op: 'any', values: ['open'] }]],
    ["Issue or pull request is opened with responses, label isn't bug or wip, and author is Other people", [by(PEOPLE), BOTH, { field: 'label', op: 'none', values: ['bug', 'wip'] }, { field: 'status', op: 'any', values: ['open'] }]],
    ['Type is issue or pull request, repository is acme/web, and author is Any bot', [by(BOTS), BOTH, { field: 'repository', op: 'any', values: [{ repo: 'acme/web' }] }]],
    ['Type is issue or pull request, repository is acme/web or globex/*, and author is Any bot', [by(BOTS), BOTH, { field: 'repository', op: 'any', values: [{ repo: 'acme/web' }, { owner: 'globex' }] }]],
    ["Issue or pull request is opened with responses, repository isn't acme/*, and author is Any bot", [by(BOTS), BOTH, { field: 'repository', op: 'none', values: [{ owner: 'acme' }] }, { field: 'status', op: 'any', values: ['open'] }]],
    [
      'Pull request is merged, and author is Any bot except renovate',
      [by(BOTS), { field: 'author', op: 'none', values: [{ bot: 'renovate' }] }, { field: 'type', op: 'any', values: ['pull-request'] }, { field: 'status', op: 'any', values: ['merged'] }],
    ],
    [
      'Pull request is merged, and author is Any bot except dependabot or renovate',
      [by(BOTS), { field: 'author', op: 'none', values: [{ bot: 'dependabot' }, { bot: 'renovate' }] }, { field: 'type', op: 'any', values: ['pull-request'] }, { field: 'status', op: 'any', values: ['merged'] }],
    ],
    ['Issue or pull request is draft or merged, and author is Any bot', [by(BOTS), BOTH, { field: 'status', op: 'any', values: ['draft', 'merged'] }]],
    ['Pull request is merged, and author is renovate', [by({ bot: 'renovate' }), { field: 'type', op: 'any', values: ['pull-request'] }, { field: 'status', op: 'any', values: ['merged'] }]],
  ])('should say "%s"', (sentence, conditions) => {
    expect(describeRule(conditions)).toBe(sentence);
  });

  it('should mark the values the user chose apart from the words around them', () => {
    const parts = describeAutoDoneRule(
      {
        match: 'all',
        conditions: [
          by(BOTS),
          { field: 'author', op: 'none', values: [{ bot: 'renovate' }] },
          { field: 'label', op: 'none', values: ['bug', 'wip'] },
          { field: 'type', op: 'any', values: ['pull-request'] },
          { field: 'status', op: 'any', values: ['merged'] },
        ],
      },
      NO_CHOICES
    );

    expect(parts.filter((part) => part.chosen).map((part) => [part.chosen, part.text])).toEqual([
      ['status', 'merged'],
      ['label', 'bug'],
      ['label', 'wip'],
      ['author', 'Any bot'],
      ['author', 'renovate'],
    ]);
  });

  const CHOICES: AutoDoneFilterChoices = {
    labels: ['WIP'],
    repositories: ['Acme/Web'],
    authors: [
      { kind: 'person', login: 'OctoCat', avatarUrl: '' },
      { kind: 'bot', login: 'Renovate', avatarUrl: '' },
      { kind: 'bot', login: 'OCTOCAT', avatarUrl: '' },
    ],
  };

  it.each<[string, AutoDoneFilterCondition[]]>([
    ['Type is issue or pull request, label is WIP, and author is OctoCat', [by({ person: 'octocat' }), BOTH, { field: 'label', op: 'any', values: ['wip'] }]],
    ['Type is issue or pull request, repository is Acme/Web, and author is Renovate', [by({ bot: 'renovate' }), BOTH, { field: 'repository', op: 'any', values: [{ repo: 'acme/web' }] }]],
    ['Type is issue or pull request, repository is Acme/*, and author is OCTOCAT', [by({ bot: 'octocat' }), BOTH, { field: 'repository', op: 'any', values: [{ owner: 'acme' }] }]],
    ['Type is issue or pull request, label is stale, and author is Renovate except hubot', [by({ bot: 'renovate' }), BOTH, { field: 'author', op: 'none', values: [{ person: 'hubot' }] }, { field: 'label', op: 'any', values: ['stale'] }]],
  ])("should show GitHub's casing where a choice has it: %s", (sentence, conditions) => {
    expect(describeRule(conditions, CHOICES)).toBe(sentence);
  });
});
