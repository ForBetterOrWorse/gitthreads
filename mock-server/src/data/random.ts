export type WeightedEntry<T> = readonly [value: T, weight: number];

export interface Random {
  next: () => number;
  int: (min: number, max: number) => number;
  pick: <T>(items: readonly T[]) => T;
  weighted: <T>(entries: readonly WeightedEntry<T>[]) => T;
  chance: (probability: number) => boolean;
}

export function createRandom(seed: number): Random {
  let state = seed >>> 0;

  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));

  const pick = <T>(items: readonly T[]): T => {
    if (items.length === 0) {
      throw new Error('Cannot pick from an empty list');
    }
    return items[int(0, items.length - 1)];
  };

  const weighted = <T>(entries: readonly WeightedEntry<T>[]): T => {
    const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
    if (entries.length === 0 || total <= 0) {
      throw new Error('Weighted entries need a positive total weight');
    }
    let threshold = next() * total;
    for (const [value, weight] of entries) {
      threshold -= weight;
      if (threshold < 0) {
        return value;
      }
    }
    return entries[entries.length - 1][0];
  };

  const chance = (probability: number): boolean => next() < probability;

  return { next, int, pick, weighted, chance };
}
