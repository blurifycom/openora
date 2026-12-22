import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { maskPhone } from '../two-factor/two-factor-delivery.service.js';
import { isLostBackupCodeRace } from '../two-factor/verify-challenge-code.js';
import { pendingIdentifier } from '../two-factor/resolve-pending-user-id.js';

describe('maskPhone', () => {
  it.each([
    ['+380501234567', '+** *** *** 67'],
    ['+447911123456', '+** *** *** 56'],
    ['12', '+** *** *** 12'],
    ['', '+** *** *** '],
  ])('masks %j as %j', (phone, expected) => {
    expect(maskPhone(phone)).toBe(expected);
  });

  it('shows nothing of the number but its last two characters', () => {
    fc.assert(
      fc.property(fc.stringMatching(/^\+[1-9][0-9]{8,14}$/), (phone) => {
        const masked = maskPhone(phone);
        expect(masked.endsWith(phone.slice(-2))).toBe(true);
        expect(masked.replace(/\D/g, '')).toBe(phone.slice(-2));
      }),
    );
  });

  it('leaks at most two digits of a one digit input only once', () => {
    expect(maskPhone('7').replace(/\D/g, '')).toBe('7');
  });
});

describe('pendingIdentifier', () => {
  it.each([
    ['2fa-abc123.signature', '2fa-abc123'],
    ['2fa-abc123', '2fa-abc123'],
    ['2fa-abc.sig.more', '2fa-abc'],
    ['2fa-', '2fa-'],
  ])('reads %j as %j', (cookie, expected) => {
    expect(pendingIdentifier(cookie)).toBe(expected);
  });

  it.each([
    [undefined],
    [''],
    ['abc123.signature'],
    ['.2fa-abc'],
    ['2FA-abc.sig'],
    [' 2fa-abc.sig'],
    ['x2fa-abc.sig'],
    ['2fa.abc'],
  ])('returns undefined for %j', (cookie) => {
    expect(pendingIdentifier(cookie)).toBeUndefined();
  });

  it('never returns an identifier holding the signature part', () => {
    fc.assert(
      fc.property(fc.string(), (cookie) => {
        const id = pendingIdentifier(cookie);
        if (id !== undefined) {
          expect(id.includes('.')).toBe(false);
          expect(id.startsWith('2fa-')).toBe(true);
        }
      }),
    );
  });
});

describe('isLostBackupCodeRace', () => {
  it.each([
    [409, true],
    [200, false],
    [400, false],
    [401, false],
    [403, false],
    [429, false],
    [500, false],
  ])('status %i gives %s', (status, expected) => {
    expect(isLostBackupCodeRace(new Response(null, { status }))).toBe(expected);
  });
});
