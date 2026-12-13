import { createRandom } from './random';

describe('createRandom', () => {
  it('should produce the same sequence for the same seed', () => {
    const a = createRandom(7);
    const b = createRandom(7);
    expect(Array.from({ length: 10 }, () => a.int(0, 1000))).toEqual(Array.from({ length: 10 }, () => b.int(0, 1000)));
  });
});
