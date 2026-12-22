import { and, eq } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import type { PlayerOffer } from '../../contract/index.js';
import { promoOptIn } from '../../schema/index.js';
import { isSlotTaken } from '../shared/with-grant-slot-lock.js';
import { BonusSlotTakenError } from '../shared/shared.errors.js';
import { offerIneligibility } from './offer-ineligibility.js';
import type { OfferDeps } from '../shared/deps.js';
import {
  resolveOfferFacts,
  firstDepositOf,
  findFirstQualifying,
  createQuoter,
} from './create-quoter.js';
import { OfferNotEligibleError } from './offer.errors.js';
import { toOffer, toPlayerOffer } from './offer.mappers.js';
import type { OfferContext } from './offer.types.js';
import { requireOffer } from './require-offer.js';

export async function optInToOffer(
  deps: OfferDeps,
  userId: Uuid,
  offerId: Uuid,
  context: OfferContext = {},
): Promise<PlayerOffer> {
  if (await deps.playEligibility.isRestricted(userId)) {
    throw new OfferNotEligibleError();
  }
  const facts = await resolveOfferFacts(deps, userId, context);
  return deps.drizzle.db.transaction(async (tx) => {
    const offer = await requireOffer(tx, offerId);
    const isFirstDeposit = firstDepositOf(
      await findFirstQualifying(deps, userId, offer, context, {
        tx,
        quote: createQuoter(deps, tx),
      }),
      facts.isFirstDeposit,
    );
    const refusal = offerIneligibility({
      offer: toOffer(offer),
      at: new Date(),
      ...facts,
      isFirstDeposit,
    });
    if (refusal !== null) {
      throw new OfferNotEligibleError();
    }
    if (
      offer.rules.periodDays === undefined &&
      !offer.allCurrencies &&
      (await isSlotTaken(tx, deps.concurrency, {
        userId,
        currency: offer.currency,
        source: 'deposit',
      }))
    ) {
      throw new BonusSlotTakenError();
    }
    const [claimed] = await tx
      .insert(promoOptIn)
      .values({ userId, offerId })
      .onConflictDoNothing()
      .returning({ id: promoOptIn.id });
    if (claimed) {
      await deps.audit.recordInTransaction(tx, {
        actorId: userId,
        actorType: 'player',
        action: 'promo.offer.claimed',
        resourceType: 'promo_opt_in',
        resourceId: claimed.id,
        after: { offerId, offerKey: offer.key },
      });
    }
    const [row] = await tx
      .select()
      .from(promoOptIn)
      .where(and(eq(promoOptIn.userId, userId), eq(promoOptIn.offerId, offerId)));
    return toPlayerOffer(offer, row ?? null);
  });
}
