import { describe, expect, it } from 'vitest';
import { PublicOfferSchema } from '../../contract/index.js';
import {
  assertCoherentTerms,
  assertPeriodicMatch,
  InvalidOfferTermsError,
  toPatch,
  toPublicOffer,
} from '../offer.service.js';

type Terms = Parameters<typeof assertCoherentTerms>[0];
type OfferRow = Parameters<typeof toPublicOffer>[0];

const terms = (over: Partial<Terms>): Terms => ({
  wageringMultiplier: '30',
  expiryDays: 7,
  ...over,
});

describe('assertCoherentTerms', () => {
  it.each([
    ['no max bet', terms({})],
    ['a flat max bet', terms({ maxBet: '5' })],
    [
      'a rate with bounds in order',
      terms({ maxBetRate: '0.1', maxBetFloor: '1', maxBetCeiling: '5' }),
    ],
    ['equal bounds', terms({ maxBetFloor: '5', maxBetCeiling: '5' })],
    ['bounds equal after trailing zeros', terms({ maxBetFloor: '5.000', maxBetCeiling: '5' })],
  ])('accepts %s', (_name, input) => {
    expect(() => assertCoherentTerms(input)).not.toThrow();
  });

  it.each([
    ['a flat max bet and a rate together', terms({ maxBet: '5', maxBetRate: '0.1' })],
    ['a floor above the ceiling', terms({ maxBetFloor: '6', maxBetCeiling: '5' })],
    [
      'a floor above the ceiling by one smallest unit',
      terms({ maxBetFloor: '5.000000000000000001', maxBetCeiling: '5' }),
    ],
  ])('refuses %s', (_name, input) => {
    expect(() => assertCoherentTerms(input)).toThrow(InvalidOfferTermsError);
  });

  it('names the first contradiction when there are two', () => {
    expect(() =>
      assertCoherentTerms(
        terms({ maxBet: '5', maxBetRate: '0.1', maxBetFloor: '6', maxBetCeiling: '5' }),
      ),
    ).toThrow(/maxBet and maxBetRate/);
  });
});

describe('assertPeriodicMatch', () => {
  it.each([
    ['a deposit offer above 100', { matchPercent: '200', rules: { firstDepositOnly: false } }],
    [
      'a periodic offer at exactly 100',
      { matchPercent: '100.00', rules: { firstDepositOnly: false, periodDays: 7 } },
    ],
  ])('accepts %s', (_name, offer) => {
    expect(() => assertPeriodicMatch(offer)).not.toThrow();
  });

  it('refuses a periodic offer above 100', () => {
    expect(() =>
      assertPeriodicMatch({
        matchPercent: '100.01',
        rules: { firstDepositOnly: false, periodDays: 7 },
      }),
    ).toThrow(InvalidOfferTermsError);
  });
});

describe('toPatch', () => {
  it('leaves both dates out when the patch does not mention them', () => {
    const patch = toPatch({ name: 'Spring reload' });
    expect(patch).toEqual({ name: 'Spring reload' });
    expect('validFrom' in patch).toBe(false);
    expect('validUntil' in patch).toBe(false);
  });

  it('clears a date with an explicit null', () => {
    expect(toPatch({ validFrom: null, validUntil: null })).toEqual({
      validFrom: null,
      validUntil: null,
    });
  });

  it('turns wire timestamps into the same instants as dates', () => {
    const patch = toPatch({
      validFrom: '2026-03-01T00:00:00.000Z',
      validUntil: '2026-03-31T23:59:59.999+02:00',
    });
    expect(patch.validFrom).toEqual(new Date('2026-03-01T00:00:00.000Z'));
    expect(patch.validUntil).toEqual(new Date('2026-03-31T21:59:59.999Z'));
  });

  it('sets one date without touching the other', () => {
    const patch = toPatch({ validUntil: '2026-03-31T00:00:00.000Z' });
    expect('validFrom' in patch).toBe(false);
    expect(patch.validUntil).toEqual(new Date('2026-03-31T00:00:00.000Z'));
  });

  it('passes money fields through untouched as exact strings', () => {
    expect(toPatch({ maxGrantAmount: '100.000000000000000001', matchPercent: '100' })).toEqual({
      maxGrantAmount: '100.000000000000000001',
      matchPercent: '100',
    });
  });
});

const MAX_BET_KEYS = ['maxBet', 'maxBetRate', 'maxBetFloor', 'maxBetCeiling'] as const;

const offerRow = (rowTerms: OfferRow['terms']): OfferRow => ({
  id: '00000000-0000-4000-8000-000000000001',
  key: 'welcome',
  name: 'Welcome bonus',
  status: 'active',
  currency: 'USD',
  allCurrencies: false,
  matchPercent: '100',
  maxGrantAmount: '50',
  minDeposit: '10',
  terms: rowTerms,
  rules: { firstDepositOnly: false },
  requiresOptIn: true,
  validFrom: null,
  validUntil: new Date('2026-12-31T00:00:00.000Z'),
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
});

describe('toPublicOffer', () => {
  it('discloses a flat max bet and leaves the rate bounds null', () => {
    const offer = toPublicOffer(offerRow(terms({ maxBet: '5', expiryDays: 7 })));
    expect(PublicOfferSchema.parse(offer)).toEqual(offer);
    expect(offer).toMatchObject({
      maxBet: '5',
      maxBetRate: null,
      maxBetFloor: null,
      maxBetCeiling: null,
    });
  });

  it('discloses a stake rate with its floor and ceiling and leaves the flat max bet null', () => {
    const offer = toPublicOffer(
      offerRow(terms({ maxBetRate: '0.1', maxBetFloor: '1', maxBetCeiling: '5' })),
    );
    expect(PublicOfferSchema.parse(offer)).toEqual(offer);
    expect(offer).toMatchObject({
      maxBet: null,
      maxBetRate: '0.1',
      maxBetFloor: '1',
      maxBetCeiling: '5',
    });
  });

  it.each([
    ['missing from the stored terms', terms({})],
    [
      'stored as null',
      terms({ maxBet: null, maxBetRate: null, maxBetFloor: null, maxBetCeiling: null }),
    ],
  ])('returns every max-bet term as null when they are %s', (_name, input) => {
    const offer = toPublicOffer(offerRow(input));
    expect(PublicOfferSchema.parse(offer)).toEqual(offer);
    for (const key of MAX_BET_KEYS) {
      expect(offer).toHaveProperty(key, null);
    }
  });

  it('discloses the expiry days alongside the wagering multiplier', () => {
    const offer = toPublicOffer(offerRow(terms({ expiryDays: 30 })));
    expect(PublicOfferSchema.parse(offer)).toEqual(offer);
    expect(offer).toMatchObject({ expiryDays: 30, wageringMultiplier: '30' });
  });
});
