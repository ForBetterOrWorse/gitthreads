import { describe, expect, it } from 'vitest';
import { parseReleaseNotes } from './release-notes';

const CHANGELOG = `# Changelog

## [0.2.0](https://github.com/example/app/compare/v0.1.0...v0.2.0) (2026-12-20)


### Features

* **inbox:** group threads by day ([1a2b3c4](https://github.com/example/app/commit/1a2b3c4))

### Bug Fixes

* keep the scroll position ([#12](https://github.com/example/app/pull/12)) ([5d6e7f8](https://github.com/example/app/commit/5d6e7f8))

## 0.1.0 (2026-12-02)


### Features

* add a tray icon ([03f842e](https://github.com/example/app/commit/03f842e))
`;

describe('parseReleaseNotes', () => {
  it('should return the section of the requested version only', () => {
    expect(parseReleaseNotes(CHANGELOG, '0.1.0')).toEqual({ date: '2026-12-02', groups: [{ title: 'Features', items: ['add a tray icon'] }] });
  });

  it('should read a heading that links to the version comparison, and drop commit and pull request links from entries', () => {
    expect(parseReleaseNotes(CHANGELOG, '0.2.0')).toEqual({
      date: '2026-12-20',
      groups: [
        { title: 'Features', items: ['inbox: group threads by day'] },
        { title: 'Bug Fixes', items: ['keep the scroll position'] },
      ],
    });
  });

  it('should return null when the changelog has no section for the version', () => {
    expect(parseReleaseNotes(CHANGELOG, '0.3.0')).toBeNull();
  });
});
