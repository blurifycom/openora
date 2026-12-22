import type { Uuid, BonusGrantTerms, BonusGrantConversion } from '@openora/core/contracts';

export type OfferContext = { isFirstDeposit?: boolean };

export type Deposit = { userId: Uuid; amount: string; currency: string; transactionId: Uuid };

export type DenominatedOffer = {
  currency: string;
  minDeposit: string;
  maxGrantAmount: string;
  terms: BonusGrantTerms;
  convertedFrom?: BonusGrantConversion;
};

export type Unpriced = { unpricedCurrency: string };

export type GrantRefusal =
  | { reason: 'no_exchange_rate'; unpricedCurrency: string }
  | { reason: 'unrepresentable_terms' };

export type Quote = (currency: string) => Promise<{ rate: string; asOf: string } | null>;

export type FirstDepositFact = boolean | Unpriced | undefined;

export const isUnpriced = (fact: FirstDepositFact): fact is Unpriced => typeof fact === 'object';

export type GrantedBonus = {
  userId: Uuid;
  grantId: Uuid;
  currency: string;
  grantedAmount: string;
  wageringRequired: string;
  offerId: Uuid;
};
