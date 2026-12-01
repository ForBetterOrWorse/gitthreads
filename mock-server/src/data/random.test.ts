import { createRandom } from './random';

describe('createRandom', () => {
  it('should produce the same sequence for the same seed', () => {
    const a = createRandom(7);
    const b = createRandom(7);
    expect(Array.from({ length: 10 }, () => a.int(0, 1000))).toEqual(Array.from({ length: 10 }, () => b.int(0, 1000)));
  });

  it('should produce different sequences for different seeds', () => {
    const a = createRandom(1);
    const b = createRandom(2);
    expect(Array.from({ length: 10 }, () => a.next())).not.toEqual(Array.from({ length: 10 }, () => b.next()));
  });

  it('should keep int within the inclusive range', () => {
    const random = createRandom(3);
    const values = Array.from({ length: 500 }, () => random.int(2, 5));
    expect(Math.min(...values)).toBe(2);
    expect(Math.max(...values)).toBe(5);
  });

  it('should pick only from the given items', () => {
    const random = createRandom(4);
    const items = ['a', 'b', 'c'];
    for (let i = 0; i < 50; i += 1) {
      expect(items).toContain(random.pick(items));
    }
  });

  it('should never choose a zero-weight entry', () => {
    const random = createRandom(5);
    for (let i = 0; i < 200; i += 1) {
      expect(
        random.weighted([
          ['never', 0],
          ['always', 1],
        ] as const)
      ).toBe('always');
    }
  });

  it('should follow the weights roughly', () => {
    const random = createRandom(6);
    let heavy = 0;
    for (let i = 0; i < 2000; i += 1) {
      if (
        random.weighted([
          ['heavy', 9],
          ['light', 1],
        ] as const) === 'heavy'
      ) {
        heavy += 1;
      }
    }
    expect(heavy).toBeGreaterThan(1650);
    expect(heavy).toBeLessThan(1950);
  });

  it.each([
    [0, false],
    [1, true],
  ])('should return the certain outcome for chance(%d)', (probability, expected) => {
    const random = createRandom(8);
    for (let i = 0; i < 50; i += 1) {
      expect(random.chance(probability)).toBe(expected);
    }
  });
});
