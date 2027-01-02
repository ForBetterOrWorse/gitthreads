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
  const SAMPLES = { 'v1.json': 'a', 'v2.json': 'b', 'v2.format.txt': 'c' };

  function checkSamples(version: number, samples: Record<string, string>) {
    return checkBackups('v1.0.0', { version: 2, samples: new Map(Object.entries(SAMPLES)) }, { version, samples: new Map(Object.entries(samples)) });
  }

  it.each([
    ['a new version when the current one is released', 2, SAMPLES, 'Raise BACKUP_VERSION to 3'],
    ['the unreleased version when there is one', 3, { ...SAMPLES, 'v3.json': 'd' }, 'Put backup format changes in version 3'],
  ])('should name %s', (_case, version, samples, advice) => {
    const result = checkSamples(version, samples);
    expect(result.problems).toEqual([]);
    expect(result.advice).toContain(advice);
  });

  it.each([
    ['an edited released sample', { ...SAMPLES, 'v1.json': 'changed' }, "v1.json shipped in v1.0.0 and can't change"],
    ['an edited released format list', { ...SAMPLES, 'v2.format.txt': 'changed' }, "v2.format.txt shipped in v1.0.0 and can't change"],
    ['a missing released sample', { 'v2.json': 'b', 'v2.format.txt': 'c' }, 'v1.json shipped in v1.0.0 but is missing'],
  ])('should refuse %s', (_case, samples, problem) => {
    expect(checkSamples(2, samples).problems).toEqual([expect.stringContaining(problem)]);
  });
});
