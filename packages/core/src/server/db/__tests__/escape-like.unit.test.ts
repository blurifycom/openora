import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { escapeLike } from '../query-helpers.js';

const escapeRegex = (char: string) => char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const likeMatches = (pattern: string, text: string) => {
  let source = '^';
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern.charAt(i);
    if (char === '\\') {
      i += 1;
      source += escapeRegex(pattern.charAt(i) || '\\');
    } else if (char === '%') {
      source += '[\\s\\S]*';
    } else if (char === '_') {
      source += '[\\s\\S]';
    } else {
      source += escapeRegex(char);
    }
  }
  return new RegExp(`${source}$`, 'u').test(text);
};

describe('escapeLike', () => {
  it.each([
    ['plain', 'plain'],
    ['100%', '100\\%'],
    ['a_b', 'a\\_b'],
    ['a\\b', 'a\\\\b'],
    ['\\%', '\\\\\\%'],
    ['%_\\', '\\%\\_\\\\'],
    ['', ''],
    ['ünï_çødé', 'ünï\\_çødé'],
  ])('escapes %j to %j', (input, expected) => {
    expect(escapeLike(input)).toBe(expected);
  });

  it('makes an escaped string match only itself', () => {
    const text = fc.string({ unit: fc.constantFrom('a', 'b', '%', '_', '\\', ' ', 'é') });
    fc.assert(
      fc.property(text, text, (value, other) => {
        const pattern = escapeLike(value);
        expect(likeMatches(pattern, value)).toBe(true);
        expect(likeMatches(pattern, other)).toBe(other === value);
      }),
    );
  });

  it('keeps a wildcard from matching other text', () => {
    expect(likeMatches(escapeLike('%'), 'anything')).toBe(false);
    expect(likeMatches(escapeLike('_'), 'x')).toBe(false);
  });
});
