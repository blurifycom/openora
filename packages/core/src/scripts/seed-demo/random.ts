export function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

export function pick<T>(rng: () => number, arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)] as T;
}

const SEED_JOIN_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function seedJoinCode(index: number): string {
  let value = index + 1;
  let code = '';
  for (let position = 0; position < 6; position += 1) {
    code = SEED_JOIN_CODE_ALPHABET[value % SEED_JOIN_CODE_ALPHABET.length] + code;
    value = Math.floor(value / SEED_JOIN_CODE_ALPHABET.length);
  }
  return code;
}

export function weighted<T>(rng: () => number, table: readonly (readonly [T, number])[]): T {
  const total = table.reduce((sum, [, w]) => sum + w, 0);
  let roll = rng() * total;
  for (const [value, w] of table) {
    roll -= w;
    if (roll <= 0) {
      return value;
    }
  }
  const last = table.at(-1);
  if (!last) {
    throw new Error('weighted: table must not be empty');
  }
  return last[0];
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
