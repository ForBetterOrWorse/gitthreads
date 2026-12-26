import path from 'node:path';
import { assertOnlyMockData } from './reset-mock-db.mjs';

const FOLDER = path.join(path.sep, 'data', 'com.example.app');

describe('assertOnlyMockData', () => {
  it('should accept the mock accounts folder and pointer', () => {
    expect(() => assertOnlyMockData(FOLDER, [path.join(FOLDER, 'accounts-mock'), path.join(FOLDER, 'active-account-mock')])).not.toThrow();
  });

  it.each([
    ['the real accounts folder', path.join(FOLDER, 'accounts')],
    ['the real account pointer', path.join(FOLDER, 'active-account')],
    ['the whole data folder', FOLDER],
    ['a path outside the data folder', path.join(path.sep, 'elsewhere', 'accounts-mock')],
  ])('should refuse %s, even next to mock data', (_case, item) => {
    expect(() => assertOnlyMockData(FOLDER, [path.join(FOLDER, 'accounts-mock'), item])).toThrow('Nothing was moved');
  });
});
