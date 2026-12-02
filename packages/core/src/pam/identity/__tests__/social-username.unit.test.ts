import { describe, expect, it } from 'vitest';
import {
  generateSocialUsername,
  socialUsernameBase,
  withUsernameSuffix,
} from '../service/social-username.service.js';

describe('socialUsernameBase', () => {
  it('slugifies the provider name', () => {
    expect(socialUsernameBase('Zoë  Müller-Smith', 'z@x.test')).toBe('zoe_muller_smith');
  });

  it('falls back to the email local part when the name is too short', () => {
    expect(socialUsernameBase('J', 'jane.doe+tag@x.test')).toBe('jane_doe_tag');
  });

  it('keeps within the username length limit', () => {
    expect(socialUsernameBase('a'.repeat(40), 'z@x.test')).toHaveLength(20);
  });

  it('skips reserved names', () => {
    expect(socialUsernameBase('Support', 'admin@x.test')).toBe('player');
  });

  it('honours operator reserved names', () => {
    expect(socialUsernameBase('Lucky Star', 'lucky.star@x.test', ['lucky'])).toBe('player');
  });
});

describe('withUsernameSuffix', () => {
  it('trims the base so the suffix still fits', () => {
    expect(withUsernameSuffix('a'.repeat(20), 12)).toBe(`${'a'.repeat(18)}12`);
  });
});

describe('generateSocialUsername', () => {
  it('adds the first free numeric suffix', async () => {
    const taken = new Set(['ada', 'ada2', 'ada3']);
    const username = await generateSocialUsername(
      { name: 'Ada', email: 'ada@x.test' },
      { operatorReserved: [], takenAmong: async () => taken },
    );
    expect(username).toBe('ada4');
  });

  it('asks for every candidate in one lookup', async () => {
    const lookups: (readonly string[])[] = [];
    await generateSocialUsername(
      { name: 'Ada', email: 'ada@x.test' },
      {
        operatorReserved: [],
        takenAmong: async (candidates) => {
          lookups.push(candidates);
          return new Set(['ada']);
        },
      },
    );
    expect(lookups).toHaveLength(1);
    expect(lookups[0]).toContain('ada');
    expect(lookups[0]).toContain('ada2');
  });

  it('gives up when every candidate is taken', async () => {
    const username = await generateSocialUsername(
      { name: 'Ada', email: 'ada@x.test' },
      {
        operatorReserved: [],
        takenAmong: async (candidates) => new Set(candidates.map((c) => c.toLowerCase())),
      },
    );
    expect(username).toBeNull();
  });
});
