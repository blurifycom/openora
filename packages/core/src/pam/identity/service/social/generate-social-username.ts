import { randomInt } from 'node:crypto';
import { isUsernameAllowed } from '../../../shared/username.js';

const USERNAME_BASE = 'player';

const SUFFIX_MIN = 10_000_000;

const SUFFIX_MAX = 100_000_000;

const CANDIDATE_COUNT = 100;

function* socialUsernameCandidates(): Generator<string> {
  for (let attempt = 0; attempt < CANDIDATE_COUNT; attempt += 1) {
    yield `${USERNAME_BASE}${randomInt(SUFFIX_MIN, SUFFIX_MAX)}`;
  }
}

export async function generateSocialUsername({
  operatorReserved,
  takenAmong,
}: {
  operatorReserved: readonly string[];
  takenAmong: (candidates: readonly string[]) => Promise<ReadonlySet<string>>;
}): Promise<string | null> {
  const candidates = [...new Set(socialUsernameCandidates())].filter((candidate) =>
    isUsernameAllowed(candidate, operatorReserved),
  );
  if (candidates.length === 0) {
    return null;
  }
  const taken = await takenAmong(candidates);
  return candidates.find((candidate) => !taken.has(candidate.toLowerCase())) ?? null;
}
