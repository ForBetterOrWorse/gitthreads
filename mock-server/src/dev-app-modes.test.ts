import { describe, expect, it } from 'vitest';
import { appModeFor } from './dev-app-modes';

describe('appModeFor', () => {
  it.each([
    { name: undefined, startedLine: 'Running `target/debug/GitThreads`' },
    { name: 'dev', startedLine: 'Running `target/debug/GitThreads`' },
    { name: 'debug', startedLine: '    Finished 1 bundle at:' },
  ])('should recognize the started line of mode $name', ({ name, startedLine }) => {
    const mode = appModeFor(name);

    expect(mode.started.test(startedLine)).toBe(true);
  });

  it('should reject an unknown mode', () => {
    expect(() => appModeFor('release')).toThrow('Unknown app mode "release"');
  });
});
