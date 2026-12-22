import { type Uuid, MONEY_SCALE } from '@openora/core/contracts';
import { findOneOrThrow } from '@openora/core/server';
import {
  type CreatePromoOfferInput,
  type PromoOffer,
  ALL_CURRENCIES_DENOMINATION,
} from '../../contract/index.js';
import { promoOffer } from '../../schema/index.js';
import { DEFAULT_FUND_SETTINGS } from '../shared/fund-bucket.js';
import { maxBetTermsIssues } from '../shared/resolve-max-bet.js';
import type { OfferDeps } from '../shared/deps.js';
import { OfferKeyTakenError, InvalidOfferTermsError } from './offer.errors.js';
import { toPatch, toOffer } from './offer.mappers.js';

export async function createOffer(
  deps: OfferDeps,
  adminId: Uuid,
  input: CreatePromoOfferInput,
): Promise<PromoOffer> {
  assertCoherentTerms(input.terms);
  assertDenomination(input);
  return deps.drizzle.db.transaction(async (tx) => {
    const inserted = await tx
      .insert(promoOffer)
      .values({
        key: input.key,
        name: input.name,
        status: input.status,
        currency: input.currency,
        allCurrencies: input.allCurrencies,
        matchPercent: input.matchPercent,
        maxGrantAmount: input.maxGrantAmount,
        minDeposit: input.minDeposit,
        terms: input.terms,
        rules: input.rules,
        requiresOptIn: input.requiresOptIn,
        ...toPatch({ validFrom: input.validFrom, validUntil: input.validUntil }),
      })
      .onConflictDoNothing({ target: promoOffer.key })
      .returning();
    const created = findOneOrThrow(inserted, new OfferKeyTakenError());
    await deps.audit.recordInTransaction(tx, {
      actorId: adminId,
      actorType: 'admin',
      action: 'promo.offer.created',
      resourceType: 'promo_offer',
      resourceId: created.id,
      after: toOffer(created),
    });
    return toOffer(created);
  });
}

export function assertCoherentTerms(terms: PromoOffer['terms']) {
  const [issue] = maxBetTermsIssues(terms);
  if (issue !== undefined) {
    throw new InvalidOfferTermsError(issue);
  }
}

export function assertDenomination(
  offer: Pick<PromoOffer, 'currency' | 'allCurrencies' | 'terms'>,
) {
  if (!offer.allCurrencies) {
    return;
  }
  if (offer.currency !== ALL_CURRENCIES_DENOMINATION) {
    throw new InvalidOfferTermsError(
      `an all-currencies offer states its amounts in ${ALL_CURRENCIES_DENOMINATION}; set currency to ${ALL_CURRENCIES_DENOMINATION}`,
    );
  }
  if ((offer.terms.funds?.decimals ?? DEFAULT_FUND_SETTINGS.decimals) < MONEY_SCALE) {
    throw new InvalidOfferTermsError(
      `an all-currencies offer grants in every currency; leave funds.decimals at ${MONEY_SCALE}`,
    );
  }
}
