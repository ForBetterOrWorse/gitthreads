import { describe, expect, it } from 'vitest';
import { sizedAvatarUrl } from './sized-avatar-url';

describe('sizedAvatarUrl', () => {
  it.each([
    ['add the size and keep the other parameters', 'https://avatars.githubusercontent.com/u/2?v=4', 'https://avatars.githubusercontent.com/u/2?v=4&s=80'],
    ['replace an existing size', 'https://avatars.githubusercontent.com/u/2?s=460&v=4', 'https://avatars.githubusercontent.com/u/2?s=80&v=4'],
    ['leave a data address unchanged', 'data:image/svg+xml,a', 'data:image/svg+xml,a'],
    ['leave the ghost fallback address unchanged', 'https://github.com/ghost.png', 'https://github.com/ghost.png'],
  ])('should %s', (_name, url, expected) => {
    expect(sizedAvatarUrl(url)).toBe(expected);
  });
});
