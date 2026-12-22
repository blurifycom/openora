import type { Uuid, BonusGrantTerms } from '@openora/core/contracts';
import {
  moneyCompare,
  type DrizzleTx,
  isPositiveMoney,
  moneyScaleBy,
  foldAsync,
} from '@openora/core/server';
import { ALL_CURRENCIES_DENOMINATION } from '../../contract/index.js';
import type { PromoOfferRow } from '../../schema/index.js';
import type { OfferDeps } from '../shared/deps.js';
import type {
  OfferContext,
  Quote,
  FirstDepositFact,
  Unpriced,
  DenominatedOffer,
} from './offer.types.js';

export async function resolveOfferFacts(
  deps: OfferDeps,
  userId: Uuid,
  context: OfferContext,
): Promise<OfferContext> {
  if (context.isFirstDeposit !== undefined) {
    return context;
  }
  const lifetime = await deps.wallet.getLifetimeDeposit(userId);
  return { ...context, isFirstDeposit: lifetime !== null && moneyCompare(lifetime, '0') === 0 };
}

export async function isFirstDepositByLifetimeTotal(
  deps: OfferDeps,
  userId: Uuid,
  depositAmount: string,
  tx?: unknown,
) {
  const lifetime = await deps.wallet.getLifetimeDeposit(userId, tx);
  return lifetime !== null && moneyCompare(lifetime, depositAmount) === 0;
}

export async function findFirstQualifying(
  deps: OfferDeps,
  userId: Uuid,
  offer: PromoOfferRow,
  scope: { context: OfferContext; tx?: DrizzleTx; before?: Uuid; quote: Quote },
): Promise<FirstDepositFact> {
  if (
    !offer.rules.firstDepositOnly ||
    scope.context.isFirstDeposit !== undefined ||
    !deps.wallet.hasQualifyingDeposit
  ) {
    return undefined;
  }
  const currencies = offer.allCurrencies
    ? (await deps.wallet.getDepositsByCurrency(userId, scope.tx)).map((row) => row.currency)
    : [offer.currency];
  const scanned = await foldAsync(currencies, {
    seed: { qualified: false, unpriced: undefined as Unpriced | undefined },
    step: async (state, currency) => {
      const priced = await denominateOffer(offer, currency, scope.quote);
      if (priced === null) {
        return { ...state, unpriced: state.unpriced ?? { unpricedCurrency: currency } };
      }
      const earlier = await deps.wallet.hasQualifyingDeposit?.(
        userId,
        { currency, minAmount: priced.minDeposit, before: scope.before },
        scope.tx,
      );
      return { ...state, qualified: Boolean(earlier) };
    },
    until: (state) => state.qualified,
  });
  return scanned.qualified ? false : (scanned.unpriced ?? true);
}

export function createQuoter(deps: OfferDeps, tx?: DrizzleTx): Quote {
  const seen = new Map<string, ReturnType<Quote>>();
  return (currency) => {
    const known = seen.get(currency);
    if (known !== undefined) {
      return known;
    }
    const pending = deps.rates
      ? deps.rates.getRate(ALL_CURRENCIES_DENOMINATION, currency, tx)
      : Promise.resolve(null);
    seen.set(currency, pending);
    return pending;
  };
}

export async function denominateOffer(
  offer: PromoOfferRow,
  currency: string,
  quote: Quote,
): Promise<DenominatedOffer | null> {
  const own = {
    currency,
    minDeposit: offer.minDeposit,
    maxGrantAmount: offer.maxGrantAmount,
    terms: offer.terms,
  };
  if (!offer.allCurrencies || currency === offer.currency) {
    return own;
  }
  const priced = await quote(currency);
  if (priced === null || !isPositiveMoney(priced.rate)) {
    return null;
  }
  return {
    ...own,
    ...convertOfferAmounts(own, priced.rate),
    convertedFrom: {
      currency: offer.currency,
      rate: priced.rate,
      asOf: priced.asOf,
      minDeposit: offer.minDeposit,
      maxGrantAmount: offer.maxGrantAmount,
    },
  };
}

export const firstDepositOf = (fact: FirstDepositFact, fallback: boolean | undefined) =>
  fact === undefined ? fallback : fact === true;

export const positiveOrZero = (amount: string) => (moneyCompare(amount, '0') > 0 ? amount : '0');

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
