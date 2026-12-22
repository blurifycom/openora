import { type AdminGuard, assertRateLimit, getUserId, requireAdmin } from '@openora/core/server';
import { MINUTE_MS, RATE_LIMIT_KEYS, makeRateLimitKey } from '@openora/core/contracts';
import {
  listOffersForPlayer,
  listPublicOffers,
  listOffersForAdmin,
} from '../service/offer/list-offers-for-player.js';
import { optInToOffer } from '../service/offer/opt-in-to-offer.js';
import { createOffer } from '../service/offer/create-offer.js';
import { updateOffer } from '../service/offer/update-offer.js';
import type { BonusRouterOs, BonusRouterDeps } from './shared.js';

const PUBLIC_OFFERS_RATE_LIMIT = { limit: 60, windowMs: MINUTE_MS };

export function offerPlayerRouter(
  os: BonusRouterOs,
  { offers, limiter, geoCheck }: BonusRouterDeps,
) {
  return {
    list: os.offers.list.handler(({ context }) => listOffersForPlayer(offers, getUserId(context))),

    listPublic: os.offers.listPublic.handler(async ({ context }) => {
      const { ip } = context.clientMeta;
      await assertRateLimit(
        limiter,
        makeRateLimitKey(RATE_LIMIT_KEYS.PROMO_PUBLIC_OFFERS_IP, ip ?? 'unknown'),
        PUBLIC_OFFERS_RATE_LIMIT,
      );
      const decision = geoCheck?.visitorGeoCheck
        ? await geoCheck.visitorGeoCheck(ip)
        : await geoCheck?.checkAccess(ip);
      if (decision && !decision.allowed) {
        return [];
      }
      return listPublicOffers(offers);
    }),

    optIn: os.offers.optIn.handler(({ input, context }) =>
      optInToOffer(offers, getUserId(context), input.id),
    ),
  };
}

export function offerAdminRouter(
  os: BonusRouterOs,
  { offers }: BonusRouterDeps,
  adminGuard: AdminGuard,
) {
  return {
    list: os.admin.offers.list
      .use(requireAdmin(adminGuard, 'bonus', 'view'))
      .handler(({ input }) => listOffersForAdmin(offers, input)),

    create: os.admin.offers.create
      .use(requireAdmin(adminGuard, 'bonus', 'create'))
      .handler(({ input, context: { admin } }) => createOffer(offers, admin.userId, input)),

    update: os.admin.offers.update
      .use(requireAdmin(adminGuard, 'bonus', 'update'))
      .handler(({ input, context: { admin } }) => updateOffer(offers, admin.userId, input)),
  };
}
