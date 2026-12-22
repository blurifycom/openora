import { eq, desc, and, asc } from 'drizzle-orm';
import type { PageQuery, Uuid } from '@openora/core/contracts';
import { pageToOffset, mapConcurrent } from '@openora/core/server';
import type { PromoOffer, PlayerOffer, PublicOffer } from '../../contract/index.js';
import { promoOffer, promoOptIn } from '../../schema/index.js';
import { offerIneligibility } from './offer-ineligibility.js';
import type { OfferDeps } from '../shared/deps.js';
import {
  resolveOfferFacts,
  createQuoter,
  firstDepositOf,
  findFirstQualifying,
} from './create-quoter.js';
import { toOffer, toPlayerOffer, toPublicOffer } from './offer.mappers.js';
import type { OfferContext } from './offer.types.js';

export async function listOffersForAdmin(
  deps: OfferDeps,
  query: PageQuery & { status?: PromoOffer['status'] },
): Promise<PromoOffer[]> {
  const rows = await deps.drizzle.db
    .select()
    .from(promoOffer)
    .where(query.status === undefined ? undefined : eq(promoOffer.status, query.status))
    .orderBy(desc(promoOffer.createdAt))
    .limit(query.limit)
    .offset(pageToOffset(query.page, query.limit));
  return rows.map(toOffer);
}

export async function listOffersForPlayer(
  deps: OfferDeps,
  userId: Uuid,
  context: OfferContext = {},
): Promise<PlayerOffer[]> {
  const rows = await deps.drizzle.db
    .select({ offer: promoOffer, optIn: promoOptIn })
    .from(promoOffer)
    .leftJoin(promoOptIn, and(eq(promoOptIn.offerId, promoOffer.id), eq(promoOptIn.userId, userId)))
    .where(eq(promoOffer.status, 'active'))
    .orderBy(asc(promoOffer.minDeposit));

  const at = new Date();
  const facts = await resolveOfferFacts(deps, userId, context);
  const quote = createQuoter(deps);
  const open = await mapConcurrent(rows, 1, async ({ offer, optIn }) => {
    const isFirstDeposit = firstDepositOf(
      await findFirstQualifying(deps, userId, offer, { context, quote }),
      facts.isFirstDeposit,
    );
    return offerIneligibility({ offer: toOffer(offer), at, ...facts, isFirstDeposit }) === null
      ? [toPlayerOffer(offer, optIn)]
      : [];
  });
  return open.flat();
}

export async function listPublicOffers(deps: OfferDeps): Promise<PublicOffer[]> {
  const rows = await deps.drizzle.db
    .select()
    .from(promoOffer)
    .where(eq(promoOffer.status, 'active'))
    .orderBy(asc(promoOffer.minDeposit));
  const at = new Date();
  return rows
    .filter(
      (offer) => offerIneligibility({ offer: toOffer(offer), at, isFirstDeposit: true }) === null,
    )
    .map(toPublicOffer);
}
