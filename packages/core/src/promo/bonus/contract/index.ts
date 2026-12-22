import * as z from 'zod';
import { oc, eventIterator } from '@orpc/contract';
import {
  BONUS_FORFEIT_REASONS,
  BONUS_GRANT_ENTRY_TYPES,
  BONUS_GRANT_SOURCES,
  BONUS_GRANT_STATUSES,
  PROMO_OFFER_STATUSES,
  BonusGrantSourceSchema,
  UuidSchema,
  PageQuerySchema,
  PromoOfferStatusSchema,
  CurrencyTickerSchema,
  paginated,
} from '@openora/core/contracts';
import {
  ConvertTransferGrantsInputSchema,
  ConvertTransferGrantsResultSchema,
} from './conversion.js';
import { AdminPlayerFundsSchema, BonusBalanceSchema, BonusBalanceUpdateSchema } from './funds.js';
import {
  AdminGrantSchema,
  ForfeitGrantInputSchema,
  ListPlayerGrantsInputSchema,
  PlayerGrantSchema,
  PlayerGrantEntrySchema,
} from './grant.js';
import {
  PlayerOfferSchema,
  PublicOfferSchema,
  PromoOfferSchema,
  CreatePromoOfferInputSchema,
  UpdatePromoOfferInputSchema,
} from './offer.js';
import {
  WagerWeightProfileDetailSchema,
  CreateWagerWeightProfileInputSchema,
  SetWagerWeightsInputSchema,
} from './weight.js';

export {
  BONUS_FORFEIT_REASONS,
  BONUS_GRANT_ENTRY_TYPES,
  BONUS_GRANT_SOURCES,
  BONUS_GRANT_STATUSES,
  PROMO_OFFER_STATUSES,
  BonusGrantSourceSchema,
};

export const bonusContract = {
  offers: {
    list: oc.route({ method: 'GET', path: '/promo/offers' }).output(z.array(PlayerOfferSchema)),

    listPublic: oc
      .route({ method: 'GET', path: '/promo/offers/public' })
      .output(z.array(PublicOfferSchema)),

    optIn: oc
      .route({ method: 'POST', path: '/promo/offers/{id}/opt-in' })
      .input(z.object({ id: UuidSchema }))
      .output(PlayerOfferSchema),
  },

  admin: {
    players: {
      funds: oc
        .route({ method: 'GET', path: '/backoffice/promo/players/{userId}/funds' })
        .input(z.object({ userId: UuidSchema }))
        .output(AdminPlayerFundsSchema),
    },

    grants: {
      list: oc
        .route({ method: 'GET', path: '/backoffice/promo/players/{userId}/grants' })
        .input(z.object({ userId: UuidSchema, ...PageQuerySchema.shape }))
        .output(z.array(AdminGrantSchema)),

      forfeit: oc
        .route({ method: 'POST', path: '/backoffice/promo/grants/{id}/forfeit' })
        .input(ForfeitGrantInputSchema)
        .output(AdminGrantSchema),

      convertTransferGrants: oc
        .route({ method: 'POST', path: '/backoffice/promo/grants/convert-transfer-grants' })
        .input(ConvertTransferGrantsInputSchema)
        .output(ConvertTransferGrantsResultSchema),
    },

    offers: {
      list: oc
        .route({ method: 'GET', path: '/backoffice/promo/offers' })
        .input(z.object({ ...PageQuerySchema.shape, status: PromoOfferStatusSchema.optional() }))
        .output(z.array(PromoOfferSchema)),

      create: oc
        .route({ method: 'POST', path: '/backoffice/promo/offers' })
        .input(CreatePromoOfferInputSchema)
        .output(PromoOfferSchema),

      update: oc
        .route({ method: 'PATCH', path: '/backoffice/promo/offers/{id}' })
        .input(UpdatePromoOfferInputSchema)
        .output(PromoOfferSchema),
    },

    weights: {
      list: oc
        .route({ method: 'GET', path: '/backoffice/promo/weight-profiles' })
        .output(z.array(WagerWeightProfileDetailSchema)),

      create: oc
        .route({ method: 'POST', path: '/backoffice/promo/weight-profiles' })
        .input(CreateWagerWeightProfileInputSchema)
        .output(WagerWeightProfileDetailSchema),

      set: oc
        .route({ method: 'PUT', path: '/backoffice/promo/weight-profiles/{id}/weights' })
        .input(SetWagerWeightsInputSchema)
        .output(WagerWeightProfileDetailSchema),
    },
  },

  balance: {
    get: oc
      .route({ method: 'GET', path: '/promo/balance' })
      .input(z.object({ currency: CurrencyTickerSchema.optional() }))
      .output(z.array(BonusBalanceSchema)),

    stream: oc
      .route({ method: 'GET', path: '/promo/balance/stream' })
      .output(eventIterator(BonusBalanceUpdateSchema)),
  },

  grants: {
    list: oc
      .route({ method: 'GET', path: '/promo/grants' })
      .input(ListPlayerGrantsInputSchema)
      .output(paginated(PlayerGrantSchema)),

    get: oc
      .route({ method: 'GET', path: '/promo/grants/{id}' })
      .input(z.object({ id: UuidSchema }))
      .output(PlayerGrantSchema),

    activate: oc
      .route({ method: 'POST', path: '/promo/grants/{id}/activate' })
      .input(z.object({ id: UuidSchema }))
      .output(PlayerGrantSchema),

    entries: oc
      .route({ method: 'GET', path: '/promo/grants/{id}/entries' })
      .input(z.object({ id: UuidSchema, ...PageQuerySchema.shape }))
      .output(paginated(PlayerGrantEntrySchema)),

    forfeit: oc
      .route({ method: 'POST', path: '/promo/grants/{id}/forfeit' })
      .input(z.object({ id: UuidSchema }))
      .output(PlayerGrantSchema),
  },
};

export * from './agent-tools.js';
export * from './shared.js';
export * from './grant.js';
export * from './weight.js';
export * from './offer.js';
export * from './funds.js';
export * from './wagering.js';
export * from './conversion.js';
