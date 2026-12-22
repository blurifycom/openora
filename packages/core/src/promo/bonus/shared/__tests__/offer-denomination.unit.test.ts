import { describe, expect, it } from 'vitest';
import {
  convertOfferAmounts,
  hasRepresentableMaxBet,
} from '../../service/offer/convert-offer-amounts.js';

const offer = {
  minDeposit: '10',
  maxGrantAmount: '100',
  terms: { wageringMultiplier: '30', expiryDays: 7 },
};

describe('convertOfferAmounts', () => {
  it('scales the minimum deposit and the grant cap by the rate', () => {
    const converted = convertOfferAmounts(offer, '2');
    expect(converted.minDeposit).toBe('20.000000000000000000');
    expect(converted.maxGrantAmount).toBe('200.000000000000000000');
  });

  it('scales a flat max bet', () => {
    const { terms } = convertOfferAmounts(
      { ...offer, terms: { ...offer.terms, maxBet: '5' } },
      '0.5',
    );
    expect(terms.maxBet).toBe('2.500000000000000000');
  });

  it('scales the floor and ceiling of a rated max bet and keeps the rate itself', () => {
    const { terms } = convertOfferAmounts(
      {
        ...offer,
        terms: { ...offer.terms, maxBetRate: '0.1', maxBetFloor: '1', maxBetCeiling: '5' },
      },
      '4',
    );
    expect(terms).toMatchObject({
      maxBetRate: '0.1',
      maxBetFloor: '4.000000000000000000',
      maxBetCeiling: '20.000000000000000000',
    });
  });

  it('leaves ratios and absent or cleared amounts alone', () => {
    const terms = {
      ...offer.terms,
      maxBet: null,
      maxWinMultiplier: '10',
      funds: {
        rolloverBase: 'bonus',
        existingBalance: 'free',
        freeFundsOrder: 'first',
        dustThresholdUsd: '0.01',
        decimals: 2,
      },
    } as const;
    expect(convertOfferAmounts({ ...offer, terms }, '3').terms).toEqual(terms);
  });

  it('truncates past the money scale rather than rounding up', () => {
    expect(convertOfferAmounts(offer, '0.666666666666666667').minDeposit).toBe(
      '6.666666666666666670',
    );
    expect(
      convertOfferAmounts({ ...offer, minDeposit: '0.000000000000000001' }, '0.5').minDeposit,
    ).toBe('0.000000000000000000');
  });
});

describe('hasRepresentableMaxBet', () => {
  it('rejects a max bet that converts to zero', () => {
    const { terms } = convertOfferAmounts(
      { ...offer, terms: { ...offer.terms, maxBet: '0.000000000000000001' } },
      '0.5',
    );
    expect(hasRepresentableMaxBet(terms)).toBe(false);
  });

  it('rejects a max-bet floor that converts to zero', () => {
    const { terms } = convertOfferAmounts(
      {
        ...offer,
        terms: {
          ...offer.terms,
          maxBetRate: '0.1',
          maxBetFloor: '0.000000000000000001',
          maxBetCeiling: '5',
        },
      },
      '0.5',
    );
    expect(hasRepresentableMaxBet(terms)).toBe(false);
  });

  it('accepts terms with no max bet and terms that stay positive', () => {
    expect(hasRepresentableMaxBet(offer.terms)).toBe(true);
    const { terms } = convertOfferAmounts(
      { ...offer, terms: { ...offer.terms, maxBet: '5' } },
      '0.5',
    );
    expect(hasRepresentableMaxBet(terms)).toBe(true);
  });
});
