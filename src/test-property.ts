export interface Prng {
  next(): number;
  int(min: number, max: number): number;
  bool(probability?: number): boolean;
  pick<T>(items: readonly T[]): T;
  string(alphabet: string, minLen: number, maxLen: number): string;
}

export function createPrng(seed: number): Prng {
  let state = seed >>> 0 || 1;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int(min: number, max: number) {
      return min + Math.floor(next() * (max - min + 1));
    },
    bool(probability = 0.5) {
      return next() < probability;
    },
    pick<T>(items: readonly T[]): T {
      return items[Math.floor(next() * items.length)]!;
    },
    string(alphabet: string, minLen: number, maxLen: number) {
      const length = minLen + Math.floor(next() * (maxLen - minLen + 1));
      let out = "";
      for (let i = 0; i < length; i += 1) {
        out += alphabet[Math.floor(next() * alphabet.length)]!;
      }
      return out;
    },
  };
}

export function forAll(
  runs: number,
  seed: number,
  property: (rng: Prng, run: number) => void,
): void {
  const rng = createPrng(seed);
  for (let run = 0; run < runs; run += 1) {
    try {
      property(rng, run);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Property failed on run ${run} (seed=${seed}): ${detail}`,
        { cause: error },
      );
    }
  }
}

export async function forAllAsync(
  runs: number,
  seed: number,
  property: (rng: Prng, run: number) => Promise<void>,
): Promise<void> {
  const rng = createPrng(seed);
  for (let run = 0; run < runs; run += 1) {
    try {
      await property(rng, run);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Property failed on run ${run} (seed=${seed}): ${detail}`,
        { cause: error },
      );
    }
  }
}
