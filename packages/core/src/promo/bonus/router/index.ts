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

export function bonusBalanceChannel(userId: Uuid): string {
  return `promo:balance:${userId}`;
}
import { BonusSlotTakenError } from '../shared/grant-slot.js';
import {
  GrantConversionService,
  TransferGrantConversionUnavailableError,
  TransferGrantConversionWalletUnavailableError,
} from '../service/grant-conversion.service.js';
import {
  GrantLifecycleService,
  GrantActivationRestrictedError,
  GrantNotActivatableError,
  GrantNotForfeitableError,
  GrantNotFoundError as GrantNotForfeitableNotFoundError,
  PlayerForfeitNotAllowedError,
} from '../service/grant-lifecycle.service.js';
import { GrantNotFoundError, GrantReaderService } from '../service/grant-reader.service.js';
import type { PlayerFundsService } from '../service/player-funds.service.js';
import {
  InvalidOfferTermsError,
  OfferClaimedError,
  OfferKeyTakenError,
  OfferNotEligibleError,
  OfferNotFoundError,
  OfferWeightProfileArchivedError,
  OfferService,
} from '../service/offer.service.js';
import {
  DefaultWeightProfileArchiveError,
  WagerWeightProfileNameTakenError,
  WeightProfileInUseError,
  WeightProfileNotFoundError,
  WeightService,
} from '../service/weight.service.js';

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

function createWeightProfileRouter({
  weights,
  adminGuard,
}: {
  weights: WeightService;
  adminGuard: AdminGuard;
}) {
  const os = implement(bonusContract.admin.weights).$context<OssContext>();

  return os.router({
    list: os.list.handler(async ({ input, context }) => {
      await adminGuard.assert(context, 'bonus', 'view');
      return weights.list(input);
    }),

    create: os.create.handler(async ({ input, context }) => {
      const { userId } = await adminGuard.assert(context, 'bonus', 'create');
      return mapErrors({ CONFLICT: WagerWeightProfileNameTakenError }, () =>
        weights.create(userId, input),
      );
    }),

    set: os.set.handler(async ({ input, context }) => {
      const { userId } = await adminGuard.assert(context, 'bonus', 'update');
      return mapErrors({ NOT_FOUND: WeightProfileNotFoundError }, () => weights.set(userId, input));
    }),

    archive: os.archive.handler(async ({ input, context }) => {
      const { userId } = await adminGuard.assert(context, 'bonus', 'update');
      return mapErrors(
        {
          NOT_FOUND: WeightProfileNotFoundError,
          CONFLICT: [DefaultWeightProfileArchiveError, WeightProfileInUseError],
        },
        () => weights.archive(userId, input.id),
      );
    }),

    restore: os.restore.handler(async ({ input, context }) => {
      const { userId } = await adminGuard.assert(context, 'bonus', 'update');
      return mapErrors({ NOT_FOUND: WeightProfileNotFoundError }, () =>
        weights.restore(userId, input.id),
      );
    }),
  });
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
  grants: GrantReaderService;
  funds: PlayerFundsService;
  offers: OfferService;
  weights: WeightService;
  lifecycle: GrantLifecycleService;
  conversion: GrantConversionService;
  realtime: RealtimeTransport;
  adminGuard: AdminGuard;
  limiter: RateLimiterAdapter<RateLimitKey>;
  geoCheck?: GeoCheckCommands;
}) {
  const os = implement(bonusContract).$context<OssContext>();

  return os.router({
    offers: {
      list: os.offers.list.handler(({ context }) => offers.listForPlayer(getUserId(context))),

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
        return offers.listPublic();
      }),

      optIn: os.offers.optIn.handler(({ input, context }) =>
        mapErrors(
          { NOT_FOUND: OfferNotFoundError, CONFLICT: [OfferNotEligibleError, BonusSlotTakenError] },
          () => offers.optIn(getUserId(context), input.id),
        ),
      ),
    },

    admin: {
      players: {
        funds: os.admin.players.funds.handler(async ({ input, context }) => {
          await adminGuard.assert(context, 'transaction', 'view');
          await adminGuard.assert(context, 'bonus', 'view');
          return funds.read(input.userId);
        }),
      },

      grants: {
        list: os.admin.grants.list.handler(async ({ input, context }) => {
          await adminGuard.assert(context, 'bonus', 'view');
          return grants.listForAdmin(input.userId, input);
        }),

        forfeit: os.admin.grants.forfeit.handler(async ({ input, context }) => {
          const { userId } = await adminGuard.assert(context);
          if (!canForfeit(await adminGuard.filterGranted(userId, FORFEIT_PERMISSIONS))) {
            await adminGuard.assert(context, 'bonus', 'cancel');
          }
          return mapErrors(
            {
              CONFLICT: GrantNotForfeitableError,
              NOT_FOUND: [GrantNotForfeitableNotFoundError, GrantNotFoundError],
            },
            async () => {
              await lifecycle.forfeit({
                grantId: input.id,
                reason: 'admin',
                actor: { id: userId, isAdmin: true },
                note: input.note,
                meta: context.clientMeta,
              });
              return grants.getForAdmin(input.id);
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
              () => conversion.convert(input, { id: userId, meta: context.clientMeta }),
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
          return offers.listForAdmin(input);
        }),

        create: os.admin.offers.create.handler(async ({ input, context }) => {
          const { userId } = await adminGuard.assert(context, 'bonus', 'create');
          return mapErrors(
            {
              CONFLICT: [OfferKeyTakenError, OfferWeightProfileArchivedError],
              UNPROCESSABLE_CONTENT: InvalidOfferTermsError,
            },
            () => offers.create(userId, input),
          );
        }),

        update: os.admin.offers.update.handler(async ({ input, context }) => {
          const { userId } = await adminGuard.assert(context, 'bonus', 'update');
          return mapErrors(
            {
              NOT_FOUND: OfferNotFoundError,
              CONFLICT: [OfferClaimedError, OfferWeightProfileArchivedError],
              UNPROCESSABLE_CONTENT: InvalidOfferTermsError,
            },
            () => offers.update(userId, input),
          );
        }),
      },

      weights: createWeightProfileRouter({ weights, adminGuard }),
    },

    balance: {
      get: os.balance.get.handler(({ input, context }) =>
        grants.balances(getUserId(context), input.currency),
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
      list: os.grants.list.handler(({ input, context }) => grants.list(getUserId(context), input)),

      get: os.grants.get.handler(({ input, context }) =>
        mapErrors({ NOT_FOUND: GrantNotFoundError }, () =>
          grants.get(getUserId(context), input.id),
        ),
      ),

      activate: os.grants.activate.handler(({ input, context }) =>
        mapErrors(
          {
            NOT_FOUND: [GrantNotForfeitableNotFoundError, GrantNotFoundError],
            CONFLICT: [
              GrantNotActivatableError,
              GrantActivationRestrictedError,
              BonusSlotTakenError,
            ],
          },
          async () => {
            const userId = getUserId(context);
            await lifecycle.activate({ userId, grantId: input.id, meta: context.clientMeta });
            return grants.get(userId, input.id);
          },
        ),
      ),

      entries: os.grants.entries.handler(({ input, context }) =>
        mapErrors({ NOT_FOUND: GrantNotFoundError }, () =>
          grants.entries(getUserId(context), input.id, input),
        ),
      ),

      forfeit: os.grants.forfeit.handler(({ input, context }) => {
        const userId = getUserId(context);
        return mapErrors(
          {
            FORBIDDEN: PlayerForfeitNotAllowedError,
            CONFLICT: GrantNotForfeitableError,
            NOT_FOUND: [GrantNotForfeitableNotFoundError, GrantNotFoundError],
          },
          async () => {
            await lifecycle.forfeitByPlayer({
              userId,
              grantId: input.id,
              meta: context.clientMeta,
            });
            return grants.get(userId, input.id);
          },
        );
      }),
    },
  });
}
