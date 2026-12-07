import { isPositiveMoney, moneyScaleBy } from '@openora/core/server';
import type { BonusGrantTerms } from '@openora/core/contracts';

export type OfferAmounts = {
  minDeposit: string;
  maxGrantAmount: string;
  terms: BonusGrantTerms;
};

const MAX_BET_AMOUNTS = ['maxBet', 'maxBetFloor', 'maxBetCeiling'] as const;

export const hasRepresentableMaxBet = (terms: BonusGrantTerms) =>
  MAX_BET_AMOUNTS.every((key) => {
    const amount = terms[key];
    return amount === null || amount === undefined || isPositiveMoney(amount);
  });

export function convertOfferAmounts(offer: OfferAmounts, rate: string): OfferAmounts {
  const terms = MAX_BET_AMOUNTS.reduce<BonusGrantTerms>((converted, key) => {
    const amount = offer.terms[key];
    return amount === null || amount === undefined
      ? converted
      : { ...converted, [key]: moneyScaleBy(amount, rate) };
  }, offer.terms);
  return {
    minDeposit: moneyScaleBy(offer.minDeposit, rate),
    maxGrantAmount: moneyScaleBy(offer.maxGrantAmount, rate),
    terms,
  };
}
