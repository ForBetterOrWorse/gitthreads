import type { AutoDoneFilterActivity } from '../../ipc/bindings/AutoDoneFilterActivity';
import type { AutoDoneFilterAuthorValue } from '../../ipc/bindings/AutoDoneFilterAuthorValue';
import type { AutoDoneFilterChoices } from '../../ipc/bindings/AutoDoneFilterChoices';
import type { AutoDoneFilterCondition } from '../../ipc/bindings/AutoDoneFilterCondition';
import type { AutoDoneFilterConditions } from '../../ipc/bindings/AutoDoneFilterConditions';
import type { AutoDoneFilterGroup } from '../../ipc/bindings/AutoDoneFilterGroup';
import type { AutoDoneFilterOp } from '../../ipc/bindings/AutoDoneFilterOp';
import type { AutoDoneFilterRepository } from '../../ipc/bindings/AutoDoneFilterRepository';
import type { AutoDoneFilterStatus } from '../../ipc/bindings/AutoDoneFilterStatus';
import type { AutoDoneFilterType } from '../../ipc/bindings/AutoDoneFilterType';
import { ATTENTION_LABELS } from '../../inbox/build-nav-tree';

export const TYPE_WORDS: Record<AutoDoneFilterType, string> = { issue: 'issue', 'pull-request': 'pull request' };
export const STATUS_WORDS: Record<AutoDoneFilterStatus, string> = { new: 'newly opened', open: 'opened with responses', draft: 'draft', merged: 'merged', closed: 'closed' };
const GROUP_WORDS: Record<AutoDoneFilterGroup, string> = { you: 'You', people: 'Other people', bots: 'Any bot' };

/** Only a pull request can be merged. */
export function isPullRequestOnly(status: string): boolean {
  return status === 'merged';
}

export type ValueField = AutoDoneFilterCondition['field'];

/** A run of text in a rule's sentence. `chosen` is the field of a value the user picked, which the page sets apart from the words around it. */
export type SentencePart = { text: string; chosen: ValueField | null };

function plain(text: string): SentencePart {
  return { text, chosen: null };
}

/** The word or comma before the item at `index` in a list that ends in "or". */
function separator(index: number, count: number): string {
  if (index < count - 1) {
    return ', ';
  }
  return count === 2 ? ' or ' : ', or ';
}

/** "a", "a or b", or "a, b, or c". */
function either(field: ValueField, values: string[]): SentencePart[] {
  return values.flatMap((text, index) => [...(index > 0 ? [plain(separator(index, values.length))] : []), { text, chosen: field }]);
}

/** Saved names are lowercase, so GitHub's casing comes from the matching choice. */
export function cased(saved: string, known: string[]): string {
  return known.find((name) => name.toLowerCase() === saved) ?? saved;
}

export function authorName(value: AutoDoneFilterAuthorValue, choices: AutoDoneFilterChoices): string {
  if ('group' in value) {
    return GROUP_WORDS[value.group];
  }
  const kind = 'bot' in value ? 'bot' : 'person';
  const login = 'bot' in value ? value.bot : value.person;
  return cased(
    login,
    choices.authors.filter((author) => author.kind === kind).map((author) => author.login)
  );
}

export function repositoryName(value: AutoDoneFilterRepository, choices: AutoDoneFilterChoices): string {
  if ('repo' in value) {
    return cased(value.repo, choices.repositories);
  }
  const owners = choices.repositories.map((repository) => repository.split('/')[0]);
  return `${cased(value.owner, owners)}/*`;
}

function negatable(field: 'label' | 'repository' | 'activity', op: AutoDoneFilterOp, names: string[]): SentencePart[] {
  return [plain(`${field} ${op === 'any' ? 'is' : "isn't"} `), ...either(field, names)];
}

/** The sentence as one string, for a name or a label that holds only text. */
export function sentenceText(parts: SentencePart[]): string {
  return parts.map((part) => part.text).join('');
}

/**
 * An Auto-done rule in words, without a period at the end. It starts with what the list groups the rule by: a repository, then a label,
 * then the authors. Excluded repositories and labels don't affect the grouping, so they come last.
 */
export function describeAutoDoneRule({ conditions }: AutoDoneFilterConditions, choices: AutoDoneFilterChoices): SentencePart[] {
  let types: AutoDoneFilterType[] = [];
  let statuses: AutoDoneFilterStatus[] = [];
  const labels: Record<AutoDoneFilterOp, SentencePart[][]> = { any: [], none: [] };
  const repositories: Record<AutoDoneFilterOp, SentencePart[][]> = { any: [], none: [] };
  let authors: string[] = [];
  let exceptAuthors: string[] = [];
  const activities: Record<AutoDoneFilterOp, AutoDoneFilterActivity[]> = { any: [], none: [] };

  conditions.forEach((condition: AutoDoneFilterCondition) => {
    switch (condition.field) {
      case 'type':
        types = condition.values;
        break;
      case 'status':
        statuses = condition.values;
        break;
      case 'label':
        labels[condition.op].push(
          negatable(
            'label',
            condition.op,
            condition.values.map((value) => cased(value, choices.labels))
          )
        );
        break;
      case 'repository':
        repositories[condition.op].push(
          negatable(
            'repository',
            condition.op,
            condition.values.map((value) => repositoryName(value, choices))
          )
        );
        break;
      case 'activity':
        activities[condition.op] = condition.values;
        break;
      case 'author':
        if (condition.op === 'any') {
          authors = condition.values.map((value) => authorName(value, choices));
        } else {
          exceptAuthors = condition.values.map((value) => authorName(value, choices));
        }
        break;
    }
  });

  const clauses: SentencePart[][] = [...repositories.any, ...labels.any, [plain('author is '), ...either('author', authors), ...(exceptAuthors.length > 0 ? [plain(' except '), ...either('author', exceptAuthors)] : [])]];
  // A rule for merged threads alone covers only pull requests, whatever its types.
  const coveredTypes: AutoDoneFilterType[] = statuses.length > 0 && statuses.every(isPullRequestOnly) ? ['pull-request'] : types;
  clauses.push([
    plain('type is '),
    ...either(
      'type',
      coveredTypes.map((type) => TYPE_WORDS[type])
    ),
  ]);
  if (statuses.length > 0) {
    clauses.push([
      plain('status is '),
      ...either(
        'status',
        statuses.map((status) => STATUS_WORDS[status])
      ),
    ]);
  }
  const activity = (op: AutoDoneFilterOp): SentencePart[][] =>
    activities[op].length > 0
      ? [
          negatable(
            'activity',
            op,
            activities[op].map((value) => ATTENTION_LABELS[value])
          ),
        ]
      : [];
  clauses.push(...activity('any'), ...repositories.none, ...labels.none, ...activity('none'));

  // A rule always has a type and an author, so there are at least two clauses, and each starts with plain words.
  const [first, ...rest] = clauses.flatMap((clause, index) => (index === 0 ? clause : [plain(index === clauses.length - 1 ? ', and ' : ', '), ...clause]));
  return [plain(first.text.charAt(0).toUpperCase() + first.text.slice(1)), ...rest];
}
