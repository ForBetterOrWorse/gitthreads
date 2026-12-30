import type { AutoDoneFilter } from '../../ipc/bindings/AutoDoneFilter';
import type { AutoDoneFilterAuthorValue } from '../../ipc/bindings/AutoDoneFilterAuthorValue';
import type { AutoDoneFilterGroup } from '../../ipc/bindings/AutoDoneFilterGroup';
import type { AutoDoneFilterRepository } from '../../ipc/bindings/AutoDoneFilterRepository';

const GROUP_RANKS: Record<AutoDoneFilterGroup, string> = { you: '0', people: '1', bots: '2' };

/** An owner ends in a slash, so it sorts right before its own repositories. */
function repositoryKey(value: AutoDoneFilterRepository): string {
  return 'repo' in value ? value.repo : `${value.owner}/`;
}

function authorKey(value: AutoDoneFilterAuthorValue): string {
  if ('group' in value) {
    return GROUP_RANKS[value.group];
  }
  return 'person' in value ? `3${value.person}` : `4${value.bot}`;
}

/** What a rule is grouped by, most important first. `undefined` means the rule includes nothing of that kind. */
type SortKey = (string | undefined)[];

function sortKey({ conditions: { conditions } }: AutoDoneFilter): SortKey {
  const repositories: string[] = [];
  const labels: string[] = [];
  const authors: string[] = [];
  // An excluded value says what a rule leaves out, so it doesn't place the rule with that value's group.
  conditions.forEach((condition) => {
    if (condition.op === 'none') {
      return;
    }
    switch (condition.field) {
      case 'repository':
        repositories.push(...condition.values.map(repositoryKey));
        break;
      case 'label':
        labels.push(...condition.values);
        break;
      case 'author':
        authors.push(...condition.values.map(authorKey));
        break;
    }
  });
  return [repositories, labels, authors].map((values) => values.sort()[0]);
}

function compareKeys(a: SortKey, b: SortKey): number {
  const index = a.findIndex((value, position) => value !== b[position]);
  if (index === -1) {
    return 0;
  }
  const [left, right] = [a[index], b[index]];
  if (left === undefined) {
    return 1;
  }
  if (right === undefined) {
    return -1;
  }
  return left < right ? -1 : 1;
}

/** Puts related rules together: by repository, then by label, then by author. Rules that tie keep their order. */
export function sortAutoDoneRules(rules: AutoDoneFilter[]): AutoDoneFilter[] {
  return rules
    .map((rule) => ({ rule, key: sortKey(rule) }))
    .sort((a, b) => compareKeys(a.key, b.key))
    .map(({ rule }) => rule);
}
