import { describe, expect, it } from 'vitest';
import type { AutoDoneFilterAuthorValue } from '../../ipc/bindings/AutoDoneFilterAuthorValue';
import type { AutoDoneFilterCondition } from '../../ipc/bindings/AutoDoneFilterCondition';
import type { AutoDoneFilterRepository } from '../../ipc/bindings/AutoDoneFilterRepository';
import { sortAutoDoneRules } from './auto-done-order';

const by = (...values: AutoDoneFilterAuthorValue[]): AutoDoneFilterCondition => ({ field: 'author', op: 'any', values });
const label = (...values: string[]): AutoDoneFilterCondition => ({ field: 'label', op: 'any', values });
const notLabel = (...values: string[]): AutoDoneFilterCondition => ({ field: 'label', op: 'none', values });
const repository = (...values: AutoDoneFilterRepository[]): AutoDoneFilterCondition => ({ field: 'repository', op: 'any', values });
const notRepository = (...values: AutoDoneFilterRepository[]): AutoDoneFilterCondition => ({ field: 'repository', op: 'none', values });

const YOU = by({ group: 'you' });
const PEOPLE = by({ group: 'people' });
const BOTS = by({ group: 'bots' });
const WEB = { repo: 'acme/web' };
const API = { repo: 'widgets/api' };

/** The ids, 1 for the first rule given, in sorted order. */
function order(...rules: AutoDoneFilterCondition[][]): number[] {
  return sortAutoDoneRules(rules.map((conditions, index) => ({ id: index + 1, enabled: true, conditions: { match: 'all', conditions } }))).map((rule) => rule.id);
}

describe('sortAutoDoneRules', () => {
  it.each<[string, AutoDoneFilterCondition[][], number[]]>([
    ['repository rules, then label rules, then the rest', [[PEOPLE], [PEOPLE, label('bug')], [PEOPLE, repository(WEB)]], [3, 2, 1]],
    [
      'rules for one repository together, whatever their labels',
      [
        [PEOPLE, label('bug'), repository(WEB)],
        [PEOPLE, repository(API)],
        [PEOPLE, repository(WEB)],
      ],
      [1, 3, 2],
    ],
    [
      'an owner before its repositories, apart from an owner with a similar name',
      [
        [PEOPLE, repository(WEB)],
        [PEOPLE, repository({ repo: 'acme-labs/web' })],
        [PEOPLE, repository({ owner: 'acme' })],
      ],
      [2, 3, 1],
    ],
    [
      'rules for one label together',
      [
        [PEOPLE, label('stale')],
        [PEOPLE, label('bug')],
        [BOTS, label('stale')],
      ],
      [2, 1, 3],
    ],
    ['the remaining rules by You, Other people, Any bot, then named authors', [[by({ person: 'ada' })], [BOTS], [PEOPLE], [YOU]], [4, 3, 2, 1]],
    [
      'a rule with several values by the first in the alphabet',
      [
        [PEOPLE, label('docs')],
        [PEOPLE, label('wip', 'bug')],
      ],
      [2, 1],
    ],
    [
      'a rule that only excludes a repository or label with the rest',
      [
        [BOTS, notRepository(WEB)],
        [PEOPLE, notLabel('bug')],
        [PEOPLE, label('stale')],
      ],
      [3, 2, 1],
    ],
    ['rules that tie in the order given', [[BOTS, notLabel('wip')], [BOTS], [BOTS, notLabel('bug')]], [1, 2, 3]],
  ])('should put %s', (_, rules, expected) => {
    expect(order(...rules)).toEqual(expected);
  });
});
