import { randomInt } from 'node:crypto';
import { isUsernameAllowed } from '../../shared/username.js';

const USERNAME_MIN_LENGTH = 3;
const USERNAME_MAX_LENGTH = 20;
const FALLBACK_USERNAME_BASE = 'player';
const SEQUENTIAL_SUFFIX_ATTEMPTS = 50;
const RANDOM_SUFFIX_ATTEMPTS = 50;

function slugify(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\p{M}\p{Cf}]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, USERNAME_MAX_LENGTH)
    .replace(/_+$/g, '');
}

export function socialUsernameBase(
  name: string,
  email: string,
  operatorReserved: readonly string[] = [],
): string {
  const localPart = email.split('@')[0] ?? '';
  const candidates = [slugify(name), slugify(localPart)];
  return (
    candidates.find(
      (candidate) =>
        candidate.length >= USERNAME_MIN_LENGTH && isUsernameAllowed(candidate, operatorReserved),
    ) ?? FALLBACK_USERNAME_BASE
  );
}

export function withUsernameSuffix(base: string, suffix: number): string {
  const digits = String(suffix);
  return `${base.slice(0, USERNAME_MAX_LENGTH - digits.length)}${digits}`;
}

export function* socialUsernameCandidates(base: string): Generator<string> {
  yield base;
  for (let suffix = 2; suffix < 2 + SEQUENTIAL_SUFFIX_ATTEMPTS; suffix += 1) {
    yield withUsernameSuffix(base, suffix);
  }
  for (let attempt = 0; attempt < RANDOM_SUFFIX_ATTEMPTS; attempt += 1) {
    yield withUsernameSuffix(base, randomInt(1_000, 1_000_000));
  }
}

export async function generateSocialUsername(
  { name, email }: { name: string; email: string },
  {
    operatorReserved,
    takenAmong,
  }: {
    operatorReserved: readonly string[];
    takenAmong: (candidates: readonly string[]) => Promise<ReadonlySet<string>>;
  },
): Promise<string | null> {
  const base = socialUsernameBase(name, email, operatorReserved);
  const candidates = [...new Set(socialUsernameCandidates(base))].filter((candidate) =>
    isUsernameAllowed(candidate, operatorReserved),
  );
  const taken = await takenAmong(candidates);
  return candidates.find((candidate) => !taken.has(candidate.toLowerCase())) ?? null;
}
