import { eq } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import { findOneOrThrow } from '@openora/core/server';
import type { UpdatePromoOfferInput, PromoOffer } from '../../contract/index.js';
import { promoOptIn, promoOffer } from '../../schema/index.js';
import type { OfferDeps } from '../shared/deps.js';
import { assertCoherentTerms, assertDenomination } from './create-offer.js';
import { OfferClaimedError, OfferNotFoundError } from './offer.errors.js';
import { toPatch, toOffer } from './offer.mappers.js';
import { requireOffer } from './require-offer.js';

export async function updateOffer(
  deps: OfferDeps,
  adminId: Uuid,
  input: UpdatePromoOfferInput,
): Promise<PromoOffer> {
  const { id, ...patch } = input;
  if (patch.terms) {
    assertCoherentTerms(patch.terms);
  }
  return deps.drizzle.db.transaction(async (tx) => {
    const before = await requireOffer(tx, id);
    assertDenomination({
      currency: patch.currency ?? before.currency,
      allCurrencies: patch.allCurrencies ?? before.allCurrencies,
      terms: patch.terms ?? before.terms,
    });
    if (
      (patch.currency !== undefined && patch.currency !== before.currency) ||
      (patch.allCurrencies !== undefined && patch.allCurrencies !== before.allCurrencies)
    ) {
      const [claimed] = await tx
        .select({ id: promoOptIn.id })
        .from(promoOptIn)
        .where(eq(promoOptIn.offerId, id))
        .limit(1);
      if (claimed) {
        throw new OfferClaimedError();
      }
    }
    const [updated] = await tx
      .update(promoOffer)
      .set(toPatch(patch))
      .where(eq(promoOffer.id, id))
      .returning();
    const after = toOffer(findOneOrThrow(updated ? [updated] : [], new OfferNotFoundError(id)));
    await deps.audit.recordInTransaction(tx, {
      actorId: adminId,
      actorType: 'admin',
      action: 'promo.offer.updated',
      resourceType: 'promo_offer',
      resourceId: id,
      before: toOffer(before),
      after,
    });
    return after;
  });
}
