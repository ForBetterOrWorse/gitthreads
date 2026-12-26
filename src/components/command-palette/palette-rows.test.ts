import { describe, expect, it } from 'vitest';
import type { SearchLevel } from '../../ipc/bindings/SearchLevel';
import { completionFor, rowsOf } from './palette-rows';

const owner: SearchLevel = { owner: 'acme', repo: null };
const repository: SearchLevel = { owner: 'acme', repo: 'Frontend' };

describe('completionFor', () => {
  it.each([
    { name: 'completes an owner by its name', text: 'AC', level: null, suggestion: owner, rest: 'me' },
    { name: 'completes a repository by its own name', text: 'fro', level: null, suggestion: repository, rest: 'ntend' },
    { name: 'completes owner/repo after a slash', text: 'Acme/fr', level: null, suggestion: repository, rest: 'ontend' },
    { name: 'completes a repository inside its owner', text: 'f', level: owner, suggestion: repository, rest: 'rontend' },
    { name: 'leaves nothing to add to a fully typed name', text: 'frontend', level: owner, suggestion: repository, rest: '' },
    { name: 'does not fit an empty field', text: '', level: owner, suggestion: repository, rest: null },
    { name: 'does not fit a trailing space', text: 'fro ', level: null, suggestion: repository, rest: null },
    { name: 'does not fit another owner before the slash', text: 'beta/f', level: null, suggestion: repository, rest: null },
    { name: 'does not fit inside another owner', text: 'f', level: { owner: 'beta', repo: null }, suggestion: repository, rest: null },
    { name: 'does not fit inside a repository', text: 'f', level: repository, suggestion: repository, rest: null },
  ])('should be right when it $name', ({ text, level, suggestion, rest }) => {
    expect(completionFor(text, level, suggestion)).toBe(rest);
  });
});

describe('rowsOf', () => {
  it.each([
    { query: 'nothing', level: repository, item: null, everywhere: true },
    { query: '#9', level: repository, item: 'acme/Frontend#9', everywhere: true },
    { query: 'beta/api#9', level: repository, item: 'beta/api#9', everywhere: false },
    { query: 'https://github.com/beta/api/pull/9', level: owner, item: 'beta/api#9', everywhere: false },
    { query: 'nothing', level: null, item: null, everywhere: false },
  ])('should offer all repositories for $query only when the level limits it', ({ query, level, item, everywhere }) => {
    const rows = rowsOf({ query, level, threads: [], suggestions: [], github: { url: 'https://github.com/search', item } });

    expect(rows.some((row) => row.kind === 'everywhere')).toBe(everywhere);
  });
});
