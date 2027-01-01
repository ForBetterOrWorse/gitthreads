import { describe, expect, it } from 'vitest';
import type { AutoDoneFilterAuthorValue } from '../../ipc/bindings/AutoDoneFilterAuthorValue';
import type { AutoDoneFilterChoices } from '../../ipc/bindings/AutoDoneFilterChoices';
import type { AutoDoneFilterCondition } from '../../ipc/bindings/AutoDoneFilterCondition';
import { describeAutoDoneRule, sentenceText } from './auto-done-sentence';

const NO_CHOICES: AutoDoneFilterChoices = { labels: [], repositories: [], owners: [], authors: [] };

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
    [
      'Author is Other people, type is pull request, status is newly opened, and activity is Requested team review',
      [by(PEOPLE), { field: 'type', op: 'any', values: ['pull-request'] }, { field: 'status', op: 'any', values: ['new'] }, { field: 'activity', op: 'any', values: ['team-review-requested'] }],
    ],
    [
      "Author is Other people, type is issue or pull request, label isn't wip, and activity isn't Requested team review or Mentioned your team",
      [by(PEOPLE), BOTH, { field: 'activity', op: 'none', values: ['team-review-requested', 'team-mention'] }, { field: 'label', op: 'none', values: ['wip'] }],
    ],
    ['Author is Any bot, type is pull request, and status is merged', [by(BOTS), { field: 'type', op: 'any', values: ['pull-request'] }, { field: 'status', op: 'any', values: ['merged'] }]],
    ['Author is Other people, type is issue, and status is closed', [by(PEOPLE), { field: 'type', op: 'any', values: ['issue'] }, { field: 'status', op: 'any', values: ['closed'] }]],
    ['Author is You, type is pull request, and status is merged or closed', [by(YOU), { field: 'type', op: 'any', values: ['pull-request'] }, { field: 'status', op: 'any', values: ['merged', 'closed'] }]],
    ['Author is Other people or Any bot, type is pull request, and status is newly opened', [by(PEOPLE, BOTS), { field: 'type', op: 'any', values: ['pull-request'] }, { field: 'status', op: 'any', values: ['new'] }]],
    ['Author is Any bot, type is issue or pull request, and status is closed', [by(BOTS), { field: 'type', op: 'any', values: ['issue', 'pull-request'] }, { field: 'status', op: 'any', values: ['closed'] }]],
    ['Author is Any bot, and type is pull request', [by(BOTS), { field: 'type', op: 'any', values: ['pull-request'] }]],
    ['Author is Any bot, type is issue or pull request, and status is merged or closed', [by(BOTS), BOTH, { field: 'status', op: 'any', values: ['merged', 'closed'] }]],
    ['Label is dependencies or stale, author is Other people or Any bot, and type is issue or pull request', [by(PEOPLE, BOTS), BOTH, { field: 'label', op: 'any', values: ['dependencies', 'stale'] }]],
    ['Label is bug, stale, or wip, author is Other people, and type is issue or pull request', [by(PEOPLE), BOTH, { field: 'label', op: 'any', values: ['bug', 'stale', 'wip'] }]],
    ['Label is bug, label is wip, author is Other people, and type is issue or pull request', [by(PEOPLE), BOTH, { field: 'label', op: 'any', values: ['bug'] }, { field: 'label', op: 'any', values: ['wip'] }]],
    ["Author is Other people, type is issue or pull request, status is opened with responses, and label isn't wip", [by(PEOPLE), BOTH, { field: 'label', op: 'none', values: ['wip'] }, { field: 'status', op: 'any', values: ['open'] }]],
    ["Author is Other people, type is issue or pull request, status is opened with responses, and label isn't bug or wip", [by(PEOPLE), BOTH, { field: 'label', op: 'none', values: ['bug', 'wip'] }, { field: 'status', op: 'any', values: ['open'] }]],
    ['Repository is acme/web, author is Any bot, and type is issue or pull request', [by(BOTS), BOTH, { field: 'repository', op: 'any', values: [{ repo: 'acme/web' }] }]],
    ['Repository is acme/web or globex/*, author is Any bot, and type is issue or pull request', [by(BOTS), BOTH, { field: 'repository', op: 'any', values: [{ repo: 'acme/web' }, { owner: 'globex' }] }]],
    [
      "Author is Any bot, type is issue or pull request, status is opened with responses, and repository isn't acme/*",
      [by(BOTS), BOTH, { field: 'repository', op: 'none', values: [{ owner: 'acme' }] }, { field: 'status', op: 'any', values: ['open'] }],
    ],
    [
      'Author is Any bot except renovate, type is pull request, and status is merged',
      [by(BOTS), { field: 'author', op: 'none', values: [{ bot: 'renovate' }] }, { field: 'type', op: 'any', values: ['pull-request'] }, { field: 'status', op: 'any', values: ['merged'] }],
    ],
    [
      'Author is Any bot except dependabot or renovate, type is pull request, and status is merged',
      [by(BOTS), { field: 'author', op: 'none', values: [{ bot: 'dependabot' }, { bot: 'renovate' }] }, { field: 'type', op: 'any', values: ['pull-request'] }, { field: 'status', op: 'any', values: ['merged'] }],
    ],
    [
      "Repository is acme/web, label is docs, author is Other people, type is pull request, status is closed, and label isn't bug",
      [
        by(PEOPLE),
        { field: 'label', op: 'none', values: ['bug'] },
        { field: 'label', op: 'any', values: ['docs'] },
        { field: 'repository', op: 'any', values: [{ repo: 'acme/web' }] },
        { field: 'type', op: 'any', values: ['pull-request'] },
        { field: 'status', op: 'any', values: ['closed'] },
      ],
    ],
    ['Author is Any bot, type is issue or pull request, and status is draft or merged', [by(BOTS), BOTH, { field: 'status', op: 'any', values: ['draft', 'merged'] }]],
    ['Author is renovate, type is pull request, and status is merged', [by({ bot: 'renovate' }), { field: 'type', op: 'any', values: ['pull-request'] }, { field: 'status', op: 'any', values: ['merged'] }]],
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
      ['author', 'Any bot'],
      ['author', 'renovate'],
      ['type', 'pull request'],
      ['status', 'merged'],
      ['label', 'bug'],
      ['label', 'wip'],
    ]);
  });

  const CHOICES: AutoDoneFilterChoices = {
    labels: ['WIP'],
    repositories: ['Acme/Web'],
    owners: [],
    authors: [
      { kind: 'person', login: 'OctoCat', avatarUrl: '' },
      { kind: 'bot', login: 'Renovate', avatarUrl: '' },
      { kind: 'bot', login: 'OCTOCAT', avatarUrl: '' },
    ],
  };

  it.each<[string, AutoDoneFilterCondition[]]>([
    ['Label is WIP, author is OctoCat, and type is issue or pull request', [by({ person: 'octocat' }), BOTH, { field: 'label', op: 'any', values: ['wip'] }]],
    ['Repository is Acme/Web, author is Renovate, and type is issue or pull request', [by({ bot: 'renovate' }), BOTH, { field: 'repository', op: 'any', values: [{ repo: 'acme/web' }] }]],
    ['Repository is Acme/*, author is OCTOCAT, and type is issue or pull request', [by({ bot: 'octocat' }), BOTH, { field: 'repository', op: 'any', values: [{ owner: 'acme' }] }]],
    ['Label is stale, author is Renovate except hubot, and type is issue or pull request', [by({ bot: 'renovate' }), BOTH, { field: 'author', op: 'none', values: [{ person: 'hubot' }] }, { field: 'label', op: 'any', values: ['stale'] }]],
  ])("should show GitHub's casing where a choice has it: %s", (sentence, conditions) => {
    expect(describeRule(conditions, CHOICES)).toBe(sentence);
  });
});
