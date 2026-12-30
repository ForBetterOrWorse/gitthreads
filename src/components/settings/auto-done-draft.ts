import type { AutoDoneFilterAuthorName } from '../../ipc/bindings/AutoDoneFilterAuthorName';
import type { AutoDoneFilterAuthorValue } from '../../ipc/bindings/AutoDoneFilterAuthorValue';
import type { AutoDoneFilterCondition } from '../../ipc/bindings/AutoDoneFilterCondition';
import type { AutoDoneFilterConditions } from '../../ipc/bindings/AutoDoneFilterConditions';
import type { AutoDoneFilterGroup } from '../../ipc/bindings/AutoDoneFilterGroup';
import type { AutoDoneFilterOp } from '../../ipc/bindings/AutoDoneFilterOp';
import type { AutoDoneFilterRepository } from '../../ipc/bindings/AutoDoneFilterRepository';
import type { AutoDoneFilterStatus } from '../../ipc/bindings/AutoDoneFilterStatus';
import type { AutoDoneFilterType } from '../../ipc/bindings/AutoDoneFilterType';
import { AUTO_DONE_RULE_TOO_BROAD, describeEmptyCondition } from '../feedback/github-errors';
import { isPullRequestOnly } from './auto-done-sentence';

/**
 * `except-author` is the author condition with the `none` operator, which the form also calls Author. It is its own
 * field because each author row works with one operator only: a rule needs an `any` author, and holds one of each.
 */
export type DraftField = 'author' | 'except-author' | 'label' | 'repository' | 'type' | 'status';

/**
 * One row of the rule form. A value is an id: `group:you`, `person:x`, `bot:x`, `label:x`, `repo:x`, or `owner:x`,
 * and a type or status is its saved word. The kind prefix keeps a person and a bot with one login apart.
 */
export type DraftRow = { key: number; field: DraftField; op: AutoDoneFilterOp; values: string[] };

export const FIELD_NAMES: Record<DraftField, string> = { author: 'Author', 'except-author': 'Author', label: 'Label', repository: 'Repository', type: 'Type', status: 'Status' };

/** Every rule has these, so their rows come first and can't be removed. */
const REQUIRED_FIELDS: DraftField[] = ['type', 'author'];

export function isRequired(field: DraftField): boolean {
  return REQUIRED_FIELDS.includes(field);
}

export const TYPES: AutoDoneFilterType[] = ['issue', 'pull-request'];

const STATUSES: AutoDoneFilterStatus[] = ['new', 'open', 'draft', 'merged', 'closed'];

export function emptyRow(key: number, field: DraftField = 'label'): DraftRow {
  return { key, field, op: field === 'except-author' ? 'none' : 'any', values: [] };
}

export function newDraft(): DraftRow[] {
  return [{ ...emptyRow(0, 'type'), values: [...TYPES] }, { ...emptyRow(1, 'author'), values: ['group:people', 'group:bots'] }, emptyRow(2)];
}

function valuesOf(draft: DraftRow[], field: DraftField): string[] {
  return draft.find((row) => row.field === field)?.values ?? [];
}

/** The statuses that fit the draft's types. An issue is never merged. */
export function statusOptions(draft: DraftRow[]): AutoDoneFilterStatus[] {
  const types = valuesOf(draft, 'type');
  const issuesOnly = types.length === 1 && types[0] === 'issue';
  return issuesOnly ? STATUSES.filter((status) => !isPullRequestOnly(status)) : STATUSES;
}

/** What each status covers, for the draft's types. */
export function statusDescriptions(draft: DraftRow[]): Record<AutoDoneFilterStatus, string> {
  const types = valuesOf(draft, 'type') as AutoDoneFilterType[];
  const noun: Noun = types.length === 1 ? types[0] : 'both';
  const subject = PLURALS[noun].charAt(0).toUpperCase() + PLURALS[noun].slice(1);
  const closed: Record<Noun, string> = {
    issue: 'Closed issues.',
    'pull-request': 'Pull requests closed without merging.',
    both: 'Closed issues, and pull requests closed without merging.',
  };
  return {
    new: `${subject} with no responses yet, excluding bot responses.`,
    open: `${subject} with at least one response, excluding bot responses.`,
    draft: `Open ${PLURALS[noun]} marked as draft, with or without responses.`,
    merged: 'Pull requests that were merged.',
    closed: closed[noun],
  };
}

/** Puts a changed row in the draft, and drops the chosen statuses that its types rule out. */
export function replaceRow(draft: DraftRow[], changed: DraftRow): DraftRow[] {
  const next = draft.map((row) => (row.key === changed.key ? changed : row));
  const options: string[] = statusOptions(next);
  return next.map((row) => (row.field === 'status' ? { ...row, values: row.values.filter((status) => options.includes(status)) } : row));
}

/** An id's kind and name, split at the first colon, because a label may hold one. */
export function splitId(id: string): { kind: string; name: string } {
  const colon = id.indexOf(':');
  return { kind: id.slice(0, colon), name: id.slice(colon + 1) };
}

function authorId(value: AutoDoneFilterAuthorValue): string {
  if ('group' in value) {
    return `group:${value.group}`;
  }
  return 'bot' in value ? `bot:${value.bot}` : `person:${value.person}`;
}

export function authorValue(id: string): AutoDoneFilterAuthorValue {
  const { kind, name } = splitId(id);
  if (kind === 'group') {
    return { group: name as AutoDoneFilterGroup };
  }
  return kind === 'bot' ? { bot: name } : { person: name };
}

export function repositoryValue(id: string): AutoDoneFilterRepository {
  const { kind, name } = splitId(id);
  return kind === 'owner' ? { owner: name } : { repo: name };
}

export function draftFromConditions({ conditions }: AutoDoneFilterConditions): DraftRow[] {
  const rows = conditions.map((condition, key): DraftRow => {
    switch (condition.field) {
      case 'author':
        return { key, field: condition.op === 'any' ? 'author' : 'except-author', op: condition.op, values: condition.values.map(authorId) };
      case 'label':
        return { key, field: 'label', op: condition.op, values: condition.values.map((label) => `label:${label}`) };
      case 'repository':
        return { key, field: 'repository', op: condition.op, values: condition.values.map((value) => ('repo' in value ? `repo:${value.repo}` : `owner:${value.owner}`)) };
      case 'type':
      case 'status':
        return { key, field: condition.field, op: condition.op, values: [...condition.values] };
    }
  });
  const required = REQUIRED_FIELDS.map((field) => rows.find((row) => row.field === field) ?? emptyRow(0, field));
  return [...required, ...rows.filter((row) => !isRequired(row.field))].map((row, key) => ({ ...row, key }));
}

function toCondition({ field, op, values }: DraftRow): AutoDoneFilterCondition {
  switch (field) {
    case 'author':
      return { field: 'author', op: 'any', values: values.map(authorValue) };
    case 'except-author':
      // The picker for this row offers no group.
      return { field: 'author', op: 'none', values: values.map(authorValue) as AutoDoneFilterAuthorName[] };
    case 'label':
      return { field, op, values: values.map((id) => splitId(id).name) };
    case 'repository':
      return { field, op, values: values.map(repositoryValue) };
    case 'type':
      return { field, op: 'any', values: values as AutoDoneFilterType[] };
    case 'status':
      return { field, op: 'any', values: values as AutoDoneFilterStatus[] };
  }
}

export function conditionsFromDraft(rows: DraftRow[]): AutoDoneFilterConditions {
  return { match: 'all', conditions: rows.map(toCondition) };
}

function coversEveryStatus(statuses: string[]): boolean {
  return STATUSES.every((status) => statuses.includes(status));
}

function narrows({ field, op, values }: DraftRow): boolean {
  switch (field) {
    case 'label':
    case 'repository':
      return op === 'any';
    case 'type':
      return values.length === 1;
    case 'status':
      return !coversEveryStatus(values);
    default:
      return false;
  }
}

const VALUE_NOUNS = { author: 'author', 'except-author': 'author', label: 'label', repository: 'repository', type: 'type', status: 'status' } as const;

type DraftProblems = {
  /** The message for each row with no value, by row key, in row order. */
  rows: Map<number, string>;
  /** Set only when every row has a value and none narrows the rule. */
  tooBroad: string | null;
};

/** What keeps the draft from being saved. The core refuses the same drafts. */
export function draftProblems(draft: DraftRow[]): DraftProblems {
  const rows = new Map(draft.filter((row) => row.values.length === 0).map((row) => [row.key, describeEmptyCondition(VALUE_NOUNS[row.field])]));
  return { rows, tooBroad: rows.size === 0 && !draft.some(narrows) ? AUTO_DONE_RULE_TOO_BROAD : null };
}

export function isComplete({ rows, tooBroad }: DraftProblems): boolean {
  return rows.size === 0 && tooBroad === null;
}

type Noun = 'issue' | 'pull-request' | 'both';

const PLURALS: Record<Noun, string> = { issue: 'issues', 'pull-request': 'pull requests', both: 'issues and pull requests' };

function subjectNoun(draft: DraftRow[]): Noun {
  const statuses = valuesOf(draft, 'status');
  if (statuses.length > 0 && statuses.every(isPullRequestOnly)) {
    return 'pull-request';
  }
  const types = valuesOf(draft, 'type');
  return types.length === 1 ? (types[0] as Noun) : 'both';
}

/** What a draft matches, such as "pull requests". */
export function draftSubject(draft: DraftRow[]): string {
  return PLURALS[subjectNoun(draft)];
}

/** "a", "a or b", or "a, b, or c". */
function orList(items: string[]): string {
  if (items.length < 3) {
    return items.join(' or ');
  }
  return `${items.slice(0, -1).join(', ')}, or ${items[items.length - 1]}`;
}

/**
 * Which matches the rule leaves in the inbox. `ended` stops before the name of the group that lists them, which
 * the form sets apart. With both, each is a list item. With one, it is a sentence without its period.
 */
export type StillShown = { open: string; ended: string } | { open: string; ended: null } | { open: null; ended: string };

/** What a complete draft does, and which of its matches the user still sees. */
export function describeDraft(draft: DraftRow[]): { effect: string; stillShown: StillShown } {
  const noun = subjectNoun(draft);
  const statuses = STATUSES.filter((status) => valuesOf(draft, 'status').includes(status));
  const authors = valuesOf(draft, 'author');
  const onlyYou = authors.length === 1 && authors[0] === 'group:you';
  const onlyNew = statuses.length === 1 && statuses[0] === 'new';
  const onlyMerged = statuses.length === 1 && statuses[0] === 'merged';
  const newAndEnded = statuses[0] === 'new' && statuses.length > 1 && statuses.slice(1).every((status) => status === 'merged' || status === 'closed');
  const comments = noun === 'issue' ? 'comments' : 'comments or reviews';

  let suffix = '';
  if (onlyNew) {
    suffix = ` until a person ${comments}`;
  } else if (onlyYou && onlyMerged) {
    suffix = ' after their branch is deleted';
  }
  const sentences = [`Saving this rule only affects later matches, which are marked as done on GitHub and hidden in GitThreads${suffix}.`];
  if (newAndEnded) {
    sentences.push(`Newly opened matches come back when a person ${comments}.`);
  }
  const canMatchYourMerged = authors.includes('group:you') && noun !== 'issue' && (statuses.length === 0 || statuses.includes('merged'));
  if (canMatchYourMerged && !(onlyYou && onlyMerged)) {
    sentences.push('Your merged pull requests are hidden only after their branch is deleted.');
  }

  return { effect: sentences.join(' '), stillShown: describeStillShown(noun, statuses, onlyYou) };
}

/** Which matches stay: open ones that ask something of the user, and ended ones with a listed mention. */
function describeStillShown(noun: Noun, statuses: string[], onlyYou: boolean): StillShown {
  const canBe = (status: string) => statuses.length === 0 || statuses.includes(status);
  const ended = [...(noun !== 'issue' && canBe('merged') ? ['merged'] : []), ...(canBe('closed') ? ['closed'] : [])];
  const canBeOpen = ['new', 'open', 'draft'].some(canBe);
  if (!canBeOpen) {
    return { open: null, ended: `This rule won't mark ${PLURALS[noun]} as done while they're listed in` };
  }
  // Nobody is asked to review an issue, or their own pull request.
  const reviews = noun !== 'issue' && !onlyYou;
  const reasons = orList(['mention you', ...(reviews ? ['request your review'] : []), 'are assigned to you']);
  if (ended.length === 0) {
    return { open: `This rule won't mark ${PLURALS[noun]} as done if they ${reasons}`, ended: null };
  }
  const endedStatuses = ended.join(' or ');
  return {
    open: `Open ${PLURALS[noun]} that ${reasons}`,
    ended: `${endedStatuses[0].toUpperCase()}${endedStatuses.slice(1)} ones still listed in`,
  };
}

/** How many threads in the app a complete draft matches. */
export function describeMatches(draft: DraftRow[], count: number): string {
  const noun = subjectNoun(draft);
  if (count === 0) {
    return `Matches no ${noun === 'both' ? 'issues or pull requests' : PLURALS[noun]} in your GitThreads inbox.`;
  }
  const one = noun === 'both' ? 'issue or pull request' : noun === 'issue' ? 'issue' : 'pull request';
  return `Matches ${count} ${count === 1 ? one : PLURALS[noun]} in your GitThreads inbox.`;
}

// The typed-name rules below mirror the core's, which refuses a rule holding any other name.

export function labelId(text: string): string | null {
  const label = text.trim().toLowerCase();
  return label === '' ? null : `label:${label}`;
}

function isSafeSegment(segment: string): boolean {
  return /^[a-z0-9_.-]+$/.test(segment) && segment !== '.' && segment !== '..';
}

/** `owner/name`, or an owner for all its repositories. */
export function repositoryId(text: string): string | null {
  const name = text.trim().toLowerCase();
  const segments = name.split('/');
  if (segments.length > 2 || !segments.every(isSafeSegment)) {
    return null;
  }
  return `${segments.length === 2 ? 'repo' : 'owner'}:${name}`;
}

/** What a typed login can be. A "[bot]" suffix means a bot, and only a person's login can hold an underscore. */
export function typedLogin(text: string): { login: string; person: boolean; bot: boolean } | null {
  const typed = text.trim().toLowerCase();
  const login = typed.replace(/\[bot\]$/, '');
  const person = typed === login && /^[a-z0-9_-]+$/.test(login);
  const bot = /^[a-z0-9-]+$/.test(login);
  return person || bot ? { login, person, bot } : null;
}
