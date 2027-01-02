import { checkBackups, checkMigrations } from './db-migration.mjs';

const RELEASED = { '0001_initial.sql': 'a', '0002_news.sql': 'b' };

function check(current: Record<string, string>) {
  return checkMigrations('v1.0.0', new Map(Object.entries(RELEASED)), new Map(Object.entries(current)));
}

describe('checkMigrations', () => {
  it.each([
    ['a new file when every migration is released', RELEASED, 'Add 0003_<slug>.sql'],
    ['the unreleased file when there is one', { ...RELEASED, '0003_labels.sql': 'c' }, 'Put schema changes in 0003_labels.sql'],
  ])('should name %s', (_case, current, advice) => {
    const result = check(current);
    expect(result.problems).toEqual([]);
    expect(result.advice).toContain(advice);
  });

  it.each([
    ['a second unreleased migration', { ...RELEASED, '0004_reminders.sql': 'd', '0003_labels.sql': 'c' }, 'Move their SQL into 0003_labels.sql'],
    ['an edited released migration', { ...RELEASED, '0002_news.sql': 'changed' }, "0002_news.sql shipped in v1.0.0 and can't change"],
    ['a missing released migration', { '0001_initial.sql': 'a' }, '0002_news.sql shipped in v1.0.0 but is missing'],
  ])('should refuse %s', (_case, current, problem) => {
    expect(check(current).problems).toEqual([expect.stringContaining(problem)]);
  });
});

describe('checkBackups', () => {
  const backups = (app: string, version: number, format: string, samples: Record<string, string> = {}) => ({ app, version, format, samples: new Map(Object.entries(samples)) });
  const beta = backups('0.9.0', 7, 'a');
  const stable = backups('1.0.0', 7, 'a', { 'v7.json': 'x' });

  it.each([
    ['a changed format with a new version', beta, backups('0.9.0', 8, 'b')],
    ['a beta format without a sample', beta, beta],
    ['a beta sample that was removed', backups('0.9.0', 7, 'a', { 'v7.json': 'x' }), backups('0.9.0', 8, 'b')],
    ['a release that has no format list', backups('0.9.0', 7, ''), beta],
    ['a stable format with a sample of it and of the one before', stable, backups('1.0.0', 8, 'b', { 'v7.json': 'x', 'v8.json': 'y' })],
  ])('should accept %s', (_case, released, current) => {
    expect(checkBackups(released, current)).toEqual([]);
  });

  it.each([
    ['a changed format with the released version', beta, backups('0.9.0', 7, 'b'), 'format.rs to 8'],
    ['a first stable version without a sample', beta, backups('1.0.0', 7, 'a'), 'v7.json is missing'],
    ['a new stable format without a sample', stable, backups('1.0.0', 8, 'b', { 'v7.json': 'x' }), 'v8.json is missing'],
    ['an edited stable sample', stable, backups('1.0.0', 7, 'a', { 'v7.json': 'changed' }), "v7.json shipped in 1.0.0 and can't change"],
    ['a removed stable sample', stable, backups('1.0.0', 8, 'b', { 'v8.json': 'y' }), "v7.json shipped in 1.0.0 and can't change"],
  ])('should refuse %s', (_case, released, current, problem) => {
    expect(checkBackups(released, current)).toEqual([expect.stringContaining(problem)]);
  });
});
