import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { maskEmail } from '../mask-email.js';

describe('maskEmail', () => {
  it.each([
    ['alice@example.com', 'a***@example.com'],
    ['ab@example.com', 'a***@example.com'],
    ['a@example.com', '***@example.com'],
    ['@example.com', '***@example.com'],
    ['nodomain', 'n***@'],
    ['', '***@'],
  ])('masks %j as %j', (email, expected) => {
    expect(maskEmail(email)).toBe(expected);
  });

  it('never shows a one character local part', () => {
    expect(maskEmail('q@example.com')).not.toContain('q');
  });

  it('keeps at most the first character of the local part', () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z0-9]{3,20}$/),
        fc.stringMatching(/^[A-Z]{3,10}\.com$/),
        (local, domain) => {
          const masked = maskEmail(`${local}@${domain}`);
          expect(masked).toBe(`${local[0]}***@${domain}`);
          expect(masked).not.toContain(local);
        },
      ),
    );
  });
});
