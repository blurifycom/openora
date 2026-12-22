import { randomUUID } from 'node:crypto';
import { implement } from '@orpc/server';
import {
  assertRateLimit,
  createEventStreamGenerator,
  getUserId,
  mapErrors,
  type AdminGuard,
  type OssContext,
} from '@openora/core/server';
import {
  MINUTE_MS,
  RATE_LIMIT_KEYS,
  makeRateLimitKey,
  type GeoCheckCommands,
  type RateLimitKey,
  type RateLimiterAdapter,
  type RealtimeTransport,
  type Uuid,
} from '@openora/core/contracts';
import { bonusContract, type BonusBalanceUpdate } from '../contract/index.js';
import { BonusSlotTakenError } from '../service/shared/shared.errors.js';
import {
  TransferGrantConversionUnavailableError,
  TransferGrantConversionWalletUnavailableError,
} from '../service/conversion/conversion.errors.js';
import { convertTransferGrants } from '../service/conversion/convert-transfer-grants.js';
import {
  type GrantConversionDeps,
  type GrantLifecycleDeps,
  type GrantReaderDeps,
  type PlayerFundsDeps,
  type OfferDeps,
  type WeightDeps,
} from '../service/shared/deps.js';
import {
  GrantActivationRestrictedError,
  GrantNotActivatableError,
  GrantNotForfeitableError,
  GrantNotFoundError,
  PlayerForfeitNotAllowedError,
} from '../service/grant/grant.errors.js';
import { forfeitGrant, forfeitGrantByPlayer } from '../service/grant/forfeit-grant.js';
import { activateGrant } from '../service/grant/activate-grant.js';
import { listGrantsForAdmin, getGrantForAdmin } from '../service/grant/list-grants-for-admin.js';
import {
  listBonusBalances,
  listGrants,
  getGrant,
  listGrantEntries,
} from '../service/grant/list-grants.js';
import { readPlayerFunds } from '../service/funds/read-player-funds.js';
import {
  InvalidOfferTermsError,
  OfferClaimedError,
  OfferKeyTakenError,
  OfferNotEligibleError,
  OfferNotFoundError,
} from '../service/offer/offer.errors.js';
import {
  listOffersForPlayer,
  listPublicOffers,
  listOffersForAdmin,
} from '../service/offer/list-offers-for-player.js';
import { optInToOffer } from '../service/offer/opt-in-to-offer.js';
import { createOffer } from '../service/offer/create-offer.js';
import { updateOffer } from '../service/offer/update-offer.js';
import {
  WagerWeightProfileNameTakenError,
  WeightProfileNotFoundError,
} from '../service/weight/weight.errors.js';
import { listWeightProfiles } from '../service/weight/list-weight-profiles.js';
import { createWeightProfile } from '../service/weight/create-weight-profile.js';
import { setWeightProfile } from '../service/weight/set-weight-profile.js';

export function bonusBalanceChannel(userId: Uuid): string {
  return `promo:balance:${userId}`;
}

const PUBLIC_OFFERS_RATE_LIMIT = { limit: 60, windowMs: MINUTE_MS };

const FORFEIT_PERMISSIONS = [
  { resource: 'bonus', action: 'cancel' },
  { resource: 'bonus', action: 'view' },
  { resource: 'player', action: 'update' },
] as const;

function canForfeit(granted: readonly (typeof FORFEIT_PERMISSIONS)[number][]): boolean {
  const holds = (resource: string, action: string) =>
    granted.some((permission) => permission.resource === resource && permission.action === action);
  return holds('bonus', 'cancel') || (holds('player', 'update') && holds('bonus', 'view'));
}

export function createBonusRouter({
  grants,
  funds,
  offers,
  weights,
  lifecycle,
  conversion,
  realtime,
  adminGuard,
  limiter,
  geoCheck,
}: {
  grants: GrantReaderDeps;
  funds: PlayerFundsDeps;
  offers: OfferDeps;
  weights: WeightDeps;
  lifecycle: GrantLifecycleDeps;
  conversion: GrantConversionDeps;
  realtime: RealtimeTransport;
  adminGuard: AdminGuard;
  limiter: RateLimiterAdapter<RateLimitKey>;
  geoCheck?: GeoCheckCommands;
}) {
  const os = implement(bonusContract).$context<OssContext>();

  return os.router({
    offers: {
      list: os.offers.list.handler(({ context }) =>
        listOffersForPlayer(offers, getUserId(context)),
      ),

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
        mapErrors(
          { NOT_FOUND: OfferNotFoundError, CONFLICT: [OfferNotEligibleError, BonusSlotTakenError] },
          () => optInToOffer(offers, getUserId(context), input.id),
        ),
      ),
    },

    admin: {
      players: {
        funds: os.admin.players.funds.handler(async ({ input, context }) => {
          await adminGuard.assert(context, 'transaction', 'view');
          await adminGuard.assert(context, 'bonus', 'view');
          return readPlayerFunds(funds, input.userId);
        }),
      },

      grants: {
        list: os.admin.grants.list.handler(async ({ input, context }) => {
          await adminGuard.assert(context, 'bonus', 'view');
          return listGrantsForAdmin(grants, input.userId, input);
        }),

        forfeit: os.admin.grants.forfeit.handler(async ({ input, context }) => {
          const { userId } = await adminGuard.assert(context);
          if (!canForfeit(await adminGuard.filterGranted(userId, FORFEIT_PERMISSIONS))) {
            await adminGuard.assert(context, 'bonus', 'cancel');
          }
          return mapErrors(
            {
              CONFLICT: GrantNotForfeitableError,
              NOT_FOUND: GrantNotFoundError,
            },
            async () => {
              await forfeitGrant(lifecycle, {
                grantId: input.id,
                reason: 'admin',
                actor: { id: userId, isAdmin: true },
                note: input.note,
                meta: context.clientMeta,
              });
              return getGrantForAdmin(grants, input.id);
            },
          );
        }),

        convertTransferGrants: os.admin.grants.convertTransferGrants.handler(
          async ({ input, context }) => {
            const { userId } = await adminGuard.assertSuperAdmin(context, {
              resource: 'bonus',
              action: 'convert-transfer-grants',
            });
            const result = await mapErrors(
              {
                CONFLICT: [
                  TransferGrantConversionUnavailableError,
                  TransferGrantConversionWalletUnavailableError,
                ],
              },
              () =>
                convertTransferGrants(conversion, input, { id: userId, meta: context.clientMeta }),
            );
            if (!input.dryRun) {
              for (const grant of result.converted) {
                await Promise.resolve(
                  realtime.publish(bonusBalanceChannel(grant.userId), {
                    eventId: randomUUID(),
                    currency: grant.currency,
                    reason: 'completed',
                  } satisfies BonusBalanceUpdate),
                ).catch(() => undefined);
              }
            }
            return result;
          },
        ),
      },

      offers: {
        list: os.admin.offers.list.handler(async ({ input, context }) => {
          await adminGuard.assert(context, 'bonus', 'view');
          return listOffersForAdmin(offers, input);
        }),

        create: os.admin.offers.create.handler(async ({ input, context }) => {
          const { userId } = await adminGuard.assert(context, 'bonus', 'create');
          return mapErrors(
            { CONFLICT: OfferKeyTakenError, UNPROCESSABLE_CONTENT: InvalidOfferTermsError },
            () => createOffer(offers, userId, input),
          );
        }),

        update: os.admin.offers.update.handler(async ({ input, context }) => {
          const { userId } = await adminGuard.assert(context, 'bonus', 'update');
          return mapErrors(
            {
              NOT_FOUND: OfferNotFoundError,
              CONFLICT: OfferClaimedError,
              UNPROCESSABLE_CONTENT: InvalidOfferTermsError,
            },
            () => updateOffer(offers, userId, input),
          );
        }),
      },

      weights: {
        list: os.admin.weights.list.handler(async ({ context }) => {
          await adminGuard.assert(context, 'bonus', 'view');
          return listWeightProfiles(weights);
        }),

        create: os.admin.weights.create.handler(async ({ input, context }) => {
          const { userId } = await adminGuard.assert(context, 'bonus', 'create');
          return mapErrors({ CONFLICT: WagerWeightProfileNameTakenError }, () =>
            createWeightProfile(weights, userId, input),
          );
        }),

        set: os.admin.weights.set.handler(async ({ input, context }) => {
          const { userId } = await adminGuard.assert(context, 'bonus', 'update');
          return mapErrors({ NOT_FOUND: WeightProfileNotFoundError }, () =>
            setWeightProfile(weights, userId, input),
          );
        }),
      },
    },

    balance: {
      get: os.balance.get.handler(({ input, context }) =>
        listBonusBalances(grants, getUserId(context), input.currency),
      ),

      stream: os.balance.stream.handler(({ context, signal }) =>
        createEventStreamGenerator(
          (push) =>
            realtime.subscribe<BonusBalanceUpdate>(bonusBalanceChannel(getUserId(context)), push),
          { signal },
        ),
      ),
    },

    grants: {
      list: os.grants.list.handler(({ input, context }) =>
        listGrants(grants, getUserId(context), input),
      ),

      get: os.grants.get.handler(({ input, context }) =>
        mapErrors({ NOT_FOUND: GrantNotFoundError }, () =>
          getGrant(grants, getUserId(context), input.id),
        ),
      ),

      activate: os.grants.activate.handler(({ input, context }) =>
        mapErrors(
          {
            NOT_FOUND: GrantNotFoundError,
            CONFLICT: [
              GrantNotActivatableError,
              GrantActivationRestrictedError,
              BonusSlotTakenError,
            ],
          },
          async () => {
            const userId = getUserId(context);
            await activateGrant(lifecycle, { userId, grantId: input.id, meta: context.clientMeta });
            return getGrant(grants, userId, input.id);
          },
        ),
      ),

      entries: os.grants.entries.handler(({ input, context }) =>
        mapErrors({ NOT_FOUND: GrantNotFoundError }, () =>
          listGrantEntries(grants, getUserId(context), input.id, input),
        ),
      ),

      forfeit: os.grants.forfeit.handler(({ input, context }) => {
        const userId = getUserId(context);
        return mapErrors(
          {
            FORBIDDEN: PlayerForfeitNotAllowedError,
            CONFLICT: GrantNotForfeitableError,
            NOT_FOUND: GrantNotFoundError,
          },
          async () => {
            await forfeitGrantByPlayer(lifecycle, {
              userId,
              grantId: input.id,
              meta: context.clientMeta,
            });
            return getGrant(grants, userId, input.id);
          },
        );
      }),
    },
  });
}
