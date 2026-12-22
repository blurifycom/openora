import { createCell, type RngAdapter } from '@openora/core/contracts';

export function createMockRngAdapter(seed?: string) {
  const state = createCell(seed ? hashSeed(seed) : (Date.now() & 0xffffffff) >>> 0);

  function nextFloat() {
    const next = state.update((current) => (current + 0x6d2b79f5) >>> 0);
    const mixed = Math.imul(next ^ (next >>> 15), next | 1);
    const remixed = mixed ^ (mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61));
    return ((remixed ^ (remixed >>> 14)) >>> 0) / 4294967296;
  }

  function nextInt(min: number, maxExclusive: number) {
    if (maxExclusive <= min) {
      throw new Error(
        `MockRngAdapter.nextInt: maxExclusive (${maxExclusive}) must be > min (${min})`,
      );
    }
    return min + Math.floor(nextFloat() * (maxExclusive - min));
  }

  return {
    seed: (value: string) => state.set(hashSeed(value)),
    nextFloat,
    nextInt,
  } satisfies RngAdapter;
}

export type MockRngAdapter = ReturnType<typeof createMockRngAdapter>;

export function hashSeed(value: string): number {
  return (
    Array.from({ length: value.length }, (_, i) => value.charCodeAt(i)).reduce(
      (hash, code) => Math.imul(hash ^ code, 16777619),
      2166136261,
    ) >>> 0
  );
}
