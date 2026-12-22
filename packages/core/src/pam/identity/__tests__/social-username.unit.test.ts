import { describe, expect, it } from 'vitest';
import { generateSocialUsername } from '../service/social/generate-social-username.js';

const noneTaken = async () => new Set<string>();

describe('generateSocialUsername', () => {
  it('builds a generic player name with a numeric suffix', async () => {
    const username = await generateSocialUsername({
      operatorReserved: [],
      takenAmong: noneTaken,
    });
    expect(username).toMatch(/^player\d{8}$/);
  });

  it('asks for every candidate in one lookup', async () => {
    const lookups: (readonly string[])[] = [];
    await generateSocialUsername({
      operatorReserved: [],
      takenAmong: async (candidates) => {
        lookups.push(candidates);
        return new Set();
      },
    });
    expect(lookups).toHaveLength(1);
    expect(lookups[0]?.length).toBeGreaterThan(1);
    expect(lookups[0]?.every((candidate) => /^player\d{8}$/.test(candidate))).toBe(true);
  });

  it('skips candidates that are already taken', async () => {
    let lookedUp: readonly string[] = [];
    const username = await generateSocialUsername({
      operatorReserved: [],
      takenAmong: async (candidates) => {
        lookedUp = candidates;
        return new Set(candidates.slice(0, -1));
      },
    });
    expect(username).toBe(lookedUp.at(-1));
  });

  it('gives up when every candidate is taken', async () => {
    const username = await generateSocialUsername({
      operatorReserved: [],
      takenAmong: async (candidates) => new Set(candidates),
    });
    expect(username).toBeNull();
  });

  it('gives up without a lookup when the operator reserves every candidate', async () => {
    let lookups = 0;
    const username = await generateSocialUsername({
      operatorReserved: ['player'],
      takenAmong: async () => {
        lookups += 1;
        return new Set();
      },
    });
    expect(username).toBeNull();
    expect(lookups).toBe(0);
  });
});
