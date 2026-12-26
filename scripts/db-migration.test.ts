import { checkMigrations } from './db-migration.mjs';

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
