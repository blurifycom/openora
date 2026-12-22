import { serializeRow } from '@openora/core/server';
import type {
  PromoOffer,
  PlayerOffer,
  PublicOffer,
  CreatePromoOfferInput,
} from '../../contract/index.js';
import type {
  PromoOffer as PromoOfferRow,
  PromoOptIn as PromoOptInRow,
} from '../../schema/index.js';

const DATE_FIELDS = ['validFrom', 'validUntil', 'createdAt', 'updatedAt'] as const;

const MONEY_FIELDS = ['matchPercent', 'maxGrantAmount', 'minDeposit'] as const;

export function toOffer(row: PromoOfferRow): PromoOffer {
  return serializeRow(row, { dateFields: [...DATE_FIELDS], decimalFields: [...MONEY_FIELDS] });
}

export function toPlayerOffer(row: PromoOfferRow, optIn: PromoOptInRow | null): PlayerOffer {
  return {
    ...toPublicOffer(row),
    optedIn: optIn !== null,
    claimed: optIn !== null && optIn.grantId !== null,
    accumulatedDeposit: optIn?.accumulatedDeposit ?? '0',
  };
}

export function toPublicOffer(row: PromoOfferRow): PublicOffer {
  const offer = toOffer(row);
  return {
    id: offer.id,
    key: offer.key,
    name: offer.name,
    currency: offer.currency,
    allCurrencies: offer.allCurrencies,
    matchPercent: offer.matchPercent,
    maxGrantAmount: offer.maxGrantAmount,
    minDeposit: offer.minDeposit,
    requiresOptIn: offer.requiresOptIn,
    validUntil: offer.validUntil,
    wageringMultiplier: offer.terms.wageringMultiplier,
    expiryDays: offer.terms.expiryDays,
    maxBet: offer.terms.maxBet ?? null,
    maxBetRate: offer.terms.maxBetRate ?? null,
    maxBetFloor: offer.terms.maxBetFloor ?? null,
    maxBetCeiling: offer.terms.maxBetCeiling ?? null,
  };
}

export function toPatch({ validFrom, validUntil, ...rest }: Partial<CreatePromoOfferInput>) {
  return {
    ...rest,
    ...(validFrom === undefined
      ? {}
      : { validFrom: validFrom === null ? null : new Date(validFrom) }),
    ...(validUntil === undefined
      ? {}
      : { validUntil: validUntil === null ? null : new Date(validUntil) }),
  };
}
