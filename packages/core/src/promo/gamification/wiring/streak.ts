import {
  type WagerTrackingCommands,
  AUDIT_WRITER,
  BONUS_GRANTS,
  EXCHANGE_RATE_READER,
  IDENTITY_READER,
  queue,
  UuidSchema,
  WALLET_READER,
  type DomainEventPayload,
  type JobQueueAdapter,
  type PromoConfig,
} from '@openora/core/contracts';
import { type DrizzleTx, DRIZZLE, EVENT_BUS, optionalPort } from '@openora/core/server';
import { recordStreakWager } from '../service/streak/record-streak-wager.js';
import { reverseStreakWager } from '../service/streak/reverse-streak-wager.js';
import type { StreakServiceDeps, StreakPayoutDeps } from '../service/streak/streak.types.js';
import * as z from 'zod';
import { StreakForfeitReasonSchema, type StreakForfeitReason } from '../contract/index.js';
import { announceReachedMilestones } from '../service/streak/announce-reached-milestones.js';
import { closeStreakDay } from '../service/streak/close-streak-day.js';
import { expireDueStreakGrants } from '../service/streak/expire-due-streak-grants.js';
import { forfeitUnclaimedStreakGrants } from '../service/streak/forfeit-unclaimed-streak-grants.js';
import {
  EmptyJobSchema,
  FORFEIT_JOB_RETRY,
  lateBound,
  type LateBound,
  gamificationLogger,
  playEligibilityReader,
  type GamificationContainer,
  type GamificationPluginContext,
} from './shared.js';

const STREAK_PAYOUT_QUEUE = queue('promo-streak-payout');
const STREAK_ANNOUNCE_QUEUE = queue('promo-streak-announce');
const STREAK_CLOSE_QUEUE = queue('promo-streak-close');
const STREAK_EXPIRE_QUEUE = queue('promo-streak-expire');
const STREAK_FORFEIT_QUEUE = queue('promo-streak-forfeit');
const STREAK_ANNOUNCE_CRON = '*/1 * * * *';
const STREAK_EXPIRE_CRON = '11 * * * *';

const StreakForfeitJobSchema = z.object({
  userId: UuidSchema,
  reason: StreakForfeitReasonSchema,
  actorId: UuidSchema.nullable(),
  actorIsAdmin: z.boolean(),
});

export function streakWagerPort(deps: StreakServiceDeps): WagerTrackingCommands {
  return {
    recordWager: (tx: DrizzleTx, args) => recordStreakWager(deps, tx, args),
    reverseWager: reverseStreakWager,
  };
}

export const streakService = (c: GamificationContainer) => ({
  drizzle: c.get(DRIZZLE),
  rates: c.get(EXCHANGE_RATE_READER),
  logger: gamificationLogger,
  audit: c.get(AUDIT_WRITER),
  identity: c.get(IDENTITY_READER),
});

function registerStreakAnnouncement(
  ctx: GamificationPluginContext,
  payouts: LateBound<StreakPayoutDeps>,
) {
  ctx.jobs.worker({
    queue: STREAK_ANNOUNCE_QUEUE,
    schema: EmptyJobSchema,
    handler: async () => {
      const streakPayouts = payouts.get();
      if (!streakPayouts) {
        gamificationLogger.warn({}, 'streak announcement skipped - service not constructed');
        return;
      }
      await announceReachedMilestones(streakPayouts, (reached) =>
        streakPayouts.events.emit('promo.streak.milestone.reached', reached),
      );
    },
  });
}

function registerStreakForfeit(
  ctx: GamificationPluginContext,
  payouts: LateBound<StreakPayoutDeps>,
) {
  ctx.jobs.worker({
    queue: STREAK_FORFEIT_QUEUE,
    schema: StreakForfeitJobSchema,
    handler: async ({ payload }) => {
      const streakPayouts = payouts.get();
      if (!streakPayouts) {
        throw new Error('promo-streak-forfeit: service not constructed');
      }
      const forfeited = await forfeitUnclaimedStreakGrants(streakPayouts, {
        userId: payload.userId,
        reason: payload.reason,
        actor:
          payload.actorId === null ? null : { id: payload.actorId, isAdmin: payload.actorIsAdmin },
      });
      if (forfeited > 0) {
        gamificationLogger.info(
          { userId: payload.userId, forfeited, reason: payload.reason },
          'unclaimed streak rewards forfeited',
        );
      }
    },
  });
}

function subscribeStreakForfeits(ctx: GamificationPluginContext, jobs: LateBound<JobQueueAdapter>) {
  const forfeitUnclaimedStreakRewards =
    (
      topic: 'rg.self_exclusion.activated' | 'rg.cooling_off.activated',
      reason: StreakForfeitReason,
    ) =>
    ({ userId, actorId, initiatedBy }: DomainEventPayload<typeof topic>) => {
      const queueClient = jobs.get();
      if (!queueClient) {
        gamificationLogger.error(
          { topic },
          'streak reward forfeit dropped - job queue not bound yet',
        );
        return;
      }
      void queueClient
        .enqueue(
          STREAK_FORFEIT_QUEUE,
          {
            userId,
            reason,
            actorId: initiatedBy === 'system' ? null : actorId,
            actorIsAdmin: initiatedBy === 'admin',
          },
          FORFEIT_JOB_RETRY,
        )
        .catch((err: unknown) =>
          gamificationLogger.error({ err, userId }, 'streak reward forfeit enqueue failed'),
        );
    };
  ctx.events.on(
    'rg.self_exclusion.activated',
    forfeitUnclaimedStreakRewards('rg.self_exclusion.activated', 'self_exclusion'),
  );
  ctx.events.on(
    'rg.cooling_off.activated',
    forfeitUnclaimedStreakRewards('rg.cooling_off.activated', 'cooling_off'),
  );
}

function registerStreakClose(
  ctx: GamificationPluginContext,
  streaks: LateBound<ReturnType<typeof streakService>>,
) {
  ctx.jobs.worker({
    queue: STREAK_CLOSE_QUEUE,
    schema: EmptyJobSchema,
    handler: async () => {
      const service = streaks.get();
      if (!service) {
        gamificationLogger.warn({}, 'streak close skipped - service not constructed');
        return;
      }
      const reset = await closeStreakDay(service, new Date());
      if (reset > 0) {
        gamificationLogger.warn(
          { reset },
          'streak close reset players who missed their qualifying day',
        );
      }
    },
  });
}

function registerStreakExpiry(
  ctx: GamificationPluginContext,
  payouts: LateBound<StreakPayoutDeps>,
) {
  ctx.jobs.worker({
    queue: STREAK_EXPIRE_QUEUE,
    schema: EmptyJobSchema,
    handler: async () => {
      const streakPayouts = payouts.get();
      if (!streakPayouts) {
        gamificationLogger.warn({}, 'streak expiry skipped - service not constructed');
        return;
      }
      const expired = await expireDueStreakGrants(streakPayouts, new Date());
      if (expired > 0) {
        gamificationLogger.info({ expired }, 'unclaimed streak rewards expired');
      }
    },
  });
}

export function wireStreak(ctx: GamificationPluginContext) {
  const payouts = lateBound<StreakPayoutDeps>();
  const streaks = lateBound<ReturnType<typeof streakService>>();
  const jobs = lateBound<JobQueueAdapter>();

  registerStreakAnnouncement(ctx, payouts);
  registerStreakForfeit(ctx, payouts);
  subscribeStreakForfeits(ctx, jobs);
  registerStreakClose(ctx, streaks);
  registerStreakExpiry(ctx, payouts);

  return {
    bindJobs: jobs.set,
    bind: (c: GamificationContainer) => {
      const streakPayouts = payouts.set({
        drizzle: c.get(DRIZZLE),
        grants: optionalPort(c, BONUS_GRANTS),
        eligibility: playEligibilityReader(c),
        rates: c.get(EXCHANGE_RATE_READER),
        walletReader: c.get(WALLET_READER),
        audit: c.get(AUDIT_WRITER),
        events: c.get(EVENT_BUS),
        logger: gamificationLogger,
      });
      return {
        streaks: streaks.set(streakService(c)),
        streakPayouts,
        streakAdmin: { drizzle: c.get(DRIZZLE), audit: c.get(AUDIT_WRITER) },
      };
    },
  };
}

export function scheduleStreaks(jobs: JobQueueAdapter, schedule: PromoConfig) {
  void jobs
    .unschedule(STREAK_PAYOUT_QUEUE, 'promo-streak-payout.cron')
    .catch((err: unknown) => gamificationLogger.error({ err }, 'streak payout unschedule failed'));
  void jobs
    .schedule(
      STREAK_ANNOUNCE_QUEUE,
      'promo-streak-announce.cron',
      {},
      { cron: STREAK_ANNOUNCE_CRON },
    )
    .catch((err: unknown) =>
      gamificationLogger.error({ err }, 'streak announcement schedule failed'),
    );
  void jobs
    .schedule(
      STREAK_CLOSE_QUEUE,
      'promo-streak-close.cron',
      {},
      { cron: schedule.streaks.closeCron },
    )
    .catch((err: unknown) => gamificationLogger.error({ err }, 'streak close schedule failed'));
  void jobs
    .schedule(STREAK_EXPIRE_QUEUE, 'promo-streak-expire.cron', {}, { cron: STREAK_EXPIRE_CRON })
    .catch((err: unknown) => gamificationLogger.error({ err }, 'streak expiry schedule failed'));
}
