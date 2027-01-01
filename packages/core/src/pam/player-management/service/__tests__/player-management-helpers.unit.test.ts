import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { KYC_STATUSES } from '@openora/core/contracts';
import { accountIneligibility } from '../account-manager.service.js';
import { kycStatusesMatching } from '../players-find.service.js';

describe('accountIneligibility', () => {
  it.each([
    ['player', true, 'not_eligible'],
    ['player', false, 'not_eligible'],
    ['admin', false, 'inactive'],
    ['support', false, 'inactive'],
    ['admin', true, null],
    ['support', true, null],
    ['Player', true, null],
  ] as const)('role %s active %s gives %j', (role, isActive, expected) => {
    expect(accountIneligibility({ role, isActive })).toBe(expected);
  });
});

describe('kycStatusesMatching', () => {
  it.each([
    [['approved'], ['approved', 'verified']],
    [['verified'], ['approved', 'verified']],
    [
      ['approved', 'verified'],
      ['approved', 'verified'],
    ],
    [['pending'], ['pending']],
    [
      ['pending', 'rejected'],
      ['pending', 'rejected'],
    ],
    [[], []],
    [
      ['pending', 'verified'],
      ['pending', 'approved', 'verified'],
    ],
  ] as const)('%j matches %j', (statuses, expected) => {
    expect(kycStatusesMatching(statuses)).toEqual(expected);
  });

  it('lists each status once and never hides approved behind verified', () => {
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...KYC_STATUSES)), (statuses) => {
        const matched = kycStatusesMatching(statuses);
        expect(new Set(matched).size).toBe(matched.length);
        expect(matched.includes('approved')).toBe(matched.includes('verified'));
        for (const status of statuses) {
          expect(matched).toContain(status);
        }
      }),
    );
  });

  it('does not mutate the input', () => {
    const statuses = ['verified'] as const;
    kycStatusesMatching(statuses);
    expect(statuses).toEqual(['verified']);
  });
});
