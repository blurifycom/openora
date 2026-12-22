import * as z from 'zod';
import {
  AUDIT_WRITER,
  BONUS_GRANTS,
  EXCHANGE_RATE_READER,
  JOB_QUEUE,
  PLATFORM_CONFIG,
  IDENTITY_READER,
  PLAYER_RANK_READER,
  LEDGER_PLAY_ELIGIBILITY,
  PLAY_ELIGIBILITY,
  RATE_LIMITER,
  RG_EXCLUSION_READER,
  WALLET_COMMANDS,
  WALLET_READER,
  resolvePromoConfig,
  UuidSchema,
  WAGER_TRACKING,
  domainEventSchemas,
  queue,
  resolveWalletDefaultCurrency,
  resolveWalletReferenceCurrency,
  type JobQueueAdapter,
  type SettledWagerArgs,
  type WagerReversalArgs,
  type WagerCloseArgs,
  type WagerWinArgs,
  type WagerTrackingArgs,
  type WagerTrackingCommands,
  type WagerTrackingWalletCredit,
} from '@openora/core/contracts';
import {
  optionalPort,
  ADMIN_GUARD,
  DRIZZLE,
  EVENT_BUS,
  createLogger,
  type CoreTokenCatalog,
  type DrizzleTx,
  type EventBus,
  type Plugin,
  type TypedContainer,
} from '@openora/core/server';
import {
  createRakebackDeps,
  type RakebackClaimDeps,
  createRankAdminDeps,
  type RankRewardClaimDeps,
  createRankPayoutDeps,
  type RankPayoutDeps,
  createRankDeps,
  type StreakPayoutDeps,
  type StreakServiceDeps,
} from './service/shared/deps.js';

import { RakebackClaimConflictError } from './service/rakeback/rakeback.errors.js';
import { autoPayRakeback } from './service/rakeback/auto-pay-rakeback.js';
import { findRakebackDueForAutoPayout } from './service/rakeback/find-rakeback-due-for-auto-payout.js';
import { notifyClaimableRakeback } from './service/rakeback/notify-claimable-rakeback.js';

import { reportRakebackLiability } from './service/rakeback/report-rakeback-liability.js';
import { autoPayRankRewards } from './service/rank/auto-pay-rank-rewards.js';
import { findRankRewardsDueForAutoPayout } from './service/rank/find-rank-rewards-due-for-auto-payout.js';
import { settleLevelUps } from './service/rank/settle-level-ups.js';
import { payPeriodicRankRewards } from './service/rank/pay-periodic-rank-rewards.js';
import { announceRankChanges } from './service/rank/announce-rank-changes.js';
import { pruneSettledPeriodWagers } from './service/rank/prune-settled-period-wagers.js';
import { pruneRoundWagers } from './service/rank/prune-round-wagers.js';

import { announceReachedMilestones } from './service/streak/announce-reached-milestones.js';
import { forfeitUnclaimedStreakGrants } from './service/streak/forfeit-unclaimed-streak-grants.js';
import { expireDueStreakGrants } from './service/streak/expire-due-streak-grants.js';
import { closeStreakDay } from './service/streak/close-streak-day.js';

import { RacePayoutService } from './service/race/race-payout.service.js';

import { RankChallengePayoutService } from './service/rank-challenge/rank-challenge-payout.service.js';
import { createGamificationRouter } from './router/index.js';
import {
  RankPayoutKindSchema,
  StreakForfeitReasonSchema,
  type StreakForfeitReason,
  rakebackLiabilityTool,
} from './contract/index.js';
import { raceWagerPort } from './wiring/race.js';
import { rakebackWagerPort } from './wiring/rakeback.js';
import { rankChallengeWagerPort } from './wiring/rank-challenge.js';
import { createPlayerRankReader, rankWagerPort } from './wiring/rank.js';
import { streakWagerPort } from './wiring/streak.js';

const logger = createLogger('promo-gamification');

const RANK_PAYOUT_QUEUE = queue('promo-rank-payout');
const STREAK_PAYOUT_QUEUE = queue('promo-streak-payout');
const STREAK_ANNOUNCE_QUEUE = queue('promo-streak-announce');
const STREAK_CLOSE_QUEUE = queue('promo-streak-close');
const STREAK_EXPIRE_QUEUE = queue('promo-streak-expire');
const STREAK_FORFEIT_QUEUE = queue('promo-streak-forfeit');
const RACE_PAYOUT_QUEUE = queue('promo-race-payout');
const RANK_CHALLENGE_PAYOUT_QUEUE = queue('promo-rank-challenge-payout');
const RANK_ANNOUNCE_QUEUE = queue('promo-rank-announce');
const RANK_PERIOD_PRUNE_QUEUE = queue('promo-rank-period-prune');
const RAKEBACK_AUTO_PAYOUT_QUEUE = queue('promo-rakeback-auto-payout');
const RANK_REWARD_AUTO_PAYOUT_QUEUE = queue('promo-rank-reward-auto-payout');
const RAKEBACK_SWEEP_QUEUE = queue('promo-rakeback-sweep');
const RAKEBACK_NOTIFY_QUEUE = queue('promo-rakeback-notify');
const RACE_PAYOUT_CRON = '*/1 * * * *';
const RANK_CHALLENGE_PAYOUT_CRON = '*/1 * * * *';
const RANK_ANNOUNCE_CRON = '*/1 * * * *';
const STREAK_ANNOUNCE_CRON = '*/1 * * * *';
const STREAK_EXPIRE_CRON = '11 * * * *';
const RANK_PERIOD_PRUNE_CRON = '30 3 * * *';
const RAKEBACK_SWEEP_CRON = '25 4 * * *';
const RAKEBACK_NOTIFY_CRON = '11 * * * *';

const RankPayoutJobSchema = z.object({ kind: RankPayoutKindSchema });
const EmptyJobSchema = z.object({});

const StreakForfeitJobSchema = z.object({
  userId: UuidSchema,
  reason: StreakForfeitReasonSchema,
  actorId: UuidSchema.nullable(),
  actorIsAdmin: z.boolean(),
});

const FORFEIT_JOB_RETRY = { attempts: 5, backoff: { type: 'exponential', delayMs: 1000 } } as const;

const AutoPayoutJobSchema = z.object({ userId: UuidSchema });

class CompositeWagerTracking implements WagerTrackingCommands {
  constructor(private readonly consumers: readonly WagerTrackingCommands[]) {}

  async recordWager(tx: DrizzleTx, args: WagerTrackingArgs): Promise<WagerTrackingWalletCredit[]> {
    const credits: WagerTrackingWalletCredit[] = [];
    for (const consumer of this.consumers) {
      credits.push(...(await consumer.recordWager(tx, args)));
    }
    return credits;
  }

  async reverseWager(tx: DrizzleTx, args: WagerReversalArgs): Promise<void> {
    for (const consumer of this.consumers) {
      await consumer.reverseWager?.(tx, args);
    }
  }

  async recordWin(tx: DrizzleTx, args: WagerWinArgs): Promise<void> {
    for (const consumer of this.consumers) {
      await consumer.recordWin?.(tx, args);
    }
  }

  async closeRound(tx: DrizzleTx, args: WagerCloseArgs): Promise<void> {
    for (const consumer of this.consumers) {
      await consumer.closeRound?.(tx, args);
    }
  }

  async recordSettledWager(
    tx: DrizzleTx,
    args: SettledWagerArgs,
  ): Promise<WagerTrackingWalletCredit[]> {
    const credits: WagerTrackingWalletCredit[] = [];
    for (const consumer of this.consumers) {
      credits.push(...((await consumer.recordSettledWager?.(tx, args)) ?? []));
    }
    return credits;
  }

  async reverseSettledWager(tx: DrizzleTx, args: WagerReversalArgs): Promise<void> {
    for (const consumer of this.consumers) {
      await consumer.reverseSettledWager?.(tx, args);
    }
  }

  async reopenSettledWager(tx: DrizzleTx, args: WagerReversalArgs): Promise<void> {
    for (const consumer of this.consumers) {
      await consumer.reopenSettledWager?.(tx, args);
    }
  }
}

const playEligibilityOf = (c: TypedContainer<CoreTokenCatalog>) => {
  if (c.has(LEDGER_PLAY_ELIGIBILITY)) {
    return c.get(LEDGER_PLAY_ELIGIBILITY);
  }
  return optionalPort(c, PLAY_ELIGIBILITY);
};

const rankService = (c: TypedContainer<CoreTokenCatalog>) =>
  createRankDeps(
    c.get(DRIZZLE),
    c.get(EXCHANGE_RATE_READER),
    c.get(AUDIT_WRITER),
    logger,
    promoConfig(c).rankPeriodic.basis,
    promoConfig(c).ranks.progressBasis,
  );

const streakService = (c: TypedContainer<CoreTokenCatalog>) => {
  return {
    drizzle: c.get(DRIZZLE),
    rates: c.get(EXCHANGE_RATE_READER),
    logger,
    audit: c.get(AUDIT_WRITER),
    identity: c.get(IDENTITY_READER),
  };
};

const raceService = (c: TypedContainer<CoreTokenCatalog>) => {
  return {
    drizzle: c.get(DRIZZLE),
    rates: c.get(EXCHANGE_RATE_READER),
    logger,
    identity: c.get(IDENTITY_READER),
  };
};

const promoConfig = (c: TypedContainer<CoreTokenCatalog>) =>
  resolvePromoConfig(optionalPort(c, PLATFORM_CONFIG));

const rakebackService = (c: TypedContainer<CoreTokenCatalog>) =>
  createRakebackDeps(
    () => optionalPort(c, WALLET_COMMANDS),
    logger,
    c.get(AUDIT_WRITER),
    promoConfig(c).rakeback,
    promoConfig(c).rankPeriodic.basis,
  );

const rankChallengeService = (c: TypedContainer<CoreTokenCatalog>) => {
  return {
    drizzle: c.get(DRIZZLE),
    rates: c.get(EXCHANGE_RATE_READER),
    logger,
    identity: c.get(IDENTITY_READER),
  };
};

export default {
  id: 'gamification',
  dependsOn: ['exchange-rate', 'audit'],
  requiresPorts: [IDENTITY_READER],
  register(ctx) {
    ctx.mcp.tool(rakebackLiabilityTool, (c) => {
      const liability = { drizzle: c.get(DRIZZLE) };
      return (input) => reportRakebackLiability(liability, input);
    });

    ctx.provide(PLAYER_RANK_READER, (c) => createPlayerRankReader(c.get(DRIZZLE)));

    ctx.provide(
      WAGER_TRACKING,
      (c) =>
        new CompositeWagerTracking([
          rankWagerPort(rankService(c)),
          rakebackWagerPort(rakebackService(c)),
          streakWagerPort(streakService(c)),
          raceWagerPort(raceService(c)),
          rankChallengeWagerPort(rankChallengeService(c)),
        ]),
    );

    let rankPayouts: RankPayoutDeps | null = null;
    let streakPayouts: StreakPayoutDeps | null = null;
    let racePayouts: RacePayoutService | null = null;
    let rankChallengePayouts: RankChallengePayoutService | null = null;
    let rakebackClaims: RakebackClaimDeps | null = null;
    let rankRewardClaims: RankRewardClaimDeps | null = null;
    let streaks: StreakServiceDeps | null = null;
    let events: EventBus | null = null;
    let jobs: JobQueueAdapter | null = null;

    ctx.jobs.worker({
      queue: RAKEBACK_AUTO_PAYOUT_QUEUE,
      schema: AutoPayoutJobSchema,
      handler: async ({ payload }) => {
        if (!rakebackClaims) {
          throw new Error('promo-rakeback-auto-payout: service not constructed');
        }
        await autoPayRakeback(rakebackClaims, payload.userId);
      },
    });

    ctx.jobs.worker({
      queue: RANK_REWARD_AUTO_PAYOUT_QUEUE,
      schema: AutoPayoutJobSchema,
      handler: async ({ payload }) => {
        if (!rankRewardClaims) {
          throw new Error('promo-rank-reward-auto-payout: service not constructed');
        }
        await autoPayRankRewards(rankRewardClaims, payload.userId);
      },
    });

    ctx.jobs.worker({
      queue: RAKEBACK_SWEEP_QUEUE,
      schema: EmptyJobSchema,
      handler: async () => {
        if (!rakebackClaims || !rankRewardClaims) {
          logger.warn({}, 'rakeback sweep skipped - service not constructed');
          return;
        }
        const failures: unknown[] = [];
        for (const userId of await findRakebackDueForAutoPayout(rakebackClaims)) {
          await autoPayRakeback(rakebackClaims, userId).catch((err: unknown) => {
            if (err instanceof RakebackClaimConflictError) {
              logger.info({ userId }, 'rakeback sweep payout raced another payout');
              return;
            }
            logger.error({ err, userId }, 'rakeback sweep payout failed');
            failures.push(err);
          });
        }
        try {
          for (const userId of await findRankRewardsDueForAutoPayout(rankRewardClaims)) {
            await autoPayRankRewards(rankRewardClaims, userId).catch((err: unknown) => {
              logger.error({ err, userId }, 'rank reward sweep payout failed');
              failures.push(err);
            });
          }
        } catch (err) {
          logger.error({ err }, 'rank reward sweep could not list who is due');
          failures.push(err);
        }
        if (failures.length > 0) {
          throw new AggregateError(failures, `rakeback sweep: ${failures.length} payouts failed`);
        }
      },
    });

    ctx.jobs.worker({
      queue: RAKEBACK_NOTIFY_QUEUE,
      schema: EmptyJobSchema,
      handler: async () => {
        if (!rakebackClaims) {
          logger.warn({}, 'rakeback reminder skipped - service not constructed');
          return;
        }
        await notifyClaimableRakeback(rakebackClaims, (claimable) =>
          events?.emit('promo.rakeback.claimable', claimable),
        );
      },
    });

    const autoPayUnclaimed =
      (topic: 'rg.self_exclusion.activated' | 'player.account.closed') => (payload: unknown) => {
        const parsed = domainEventSchemas[topic].safeParse(payload);
        if (!parsed.success) {
          logger.error({ topic }, 'auto-payout skipped - event payload failed validation');
          return;
        }
        if (!jobs) {
          logger.error({ topic }, 'auto-payout dropped - job queue not bound yet');
          return;
        }
        const { userId } = parsed.data;
        for (const queueName of [RAKEBACK_AUTO_PAYOUT_QUEUE, RANK_REWARD_AUTO_PAYOUT_QUEUE]) {
          void jobs
            .enqueue(queueName, { userId }, FORFEIT_JOB_RETRY)
            .catch((err: unknown) =>
              logger.error({ err, userId, queue: queueName }, 'auto-payout enqueue failed'),
            );
        }
      };

    ctx.jobs.worker({
      queue: RANK_PAYOUT_QUEUE,
      schema: RankPayoutJobSchema,
      handler: async ({ payload }) => {
        if (!rankPayouts) {
          logger.warn({ kind: payload.kind }, 'rank payout skipped - service not constructed');
          return;
        }
        if (payload.kind === 'levelUp') {
          await settleLevelUps(rankPayouts);
        } else {
          await payPeriodicRankRewards(rankPayouts, payload.kind, new Date());
        }
      },
    });

    ctx.jobs.worker({
      queue: RANK_ANNOUNCE_QUEUE,
      schema: EmptyJobSchema,
      handler: async () => {
        if (!rankPayouts) {
          logger.warn({}, 'rank announcement skipped - service not constructed');
          return;
        }
        for (const change of await announceRankChanges(rankPayouts)) {
          events?.emit('promo.rank.changed', change);
        }
      },
    });

    ctx.jobs.worker({
      queue: RANK_PERIOD_PRUNE_QUEUE,
      schema: EmptyJobSchema,
      handler: async () => {
        if (!rankPayouts) {
          logger.warn({}, 'rank period prune skipped - service not constructed');
          return;
        }
        const count = await pruneSettledPeriodWagers(rankPayouts);
        const rounds = await pruneRoundWagers(rankPayouts, new Date());
        logger.info({ count, rounds }, 'rank period counters and round wagers pruned');
      },
    });

    ctx.jobs.worker({
      queue: STREAK_ANNOUNCE_QUEUE,
      schema: EmptyJobSchema,
      handler: async () => {
        if (!streakPayouts) {
          logger.warn({}, 'streak announcement skipped - service not constructed');
          return;
        }
        await announceReachedMilestones(streakPayouts, (reached) =>
          events?.emit('promo.streak.milestone.reached', reached),
        );
      },
    });

    ctx.jobs.worker({
      queue: STREAK_FORFEIT_QUEUE,
      schema: StreakForfeitJobSchema,
      handler: async ({ payload }) => {
        if (!streakPayouts) {
          throw new Error('promo-streak-forfeit: service not constructed');
        }
        const forfeited = await forfeitUnclaimedStreakGrants(streakPayouts, {
          userId: payload.userId,
          reason: payload.reason,
          actor:
            payload.actorId === null
              ? null
              : { id: payload.actorId, isAdmin: payload.actorIsAdmin },
        });
        if (forfeited > 0) {
          logger.info(
            { userId: payload.userId, forfeited, reason: payload.reason },
            'unclaimed streak rewards forfeited',
          );
        }
      },
    });

    const forfeitUnclaimedStreakRewards =
      (
        topic: 'rg.self_exclusion.activated' | 'rg.cooling_off.activated',
        reason: StreakForfeitReason,
      ) =>
      (payload: unknown) => {
        const parsed = domainEventSchemas[topic].safeParse(payload);
        if (!parsed.success) {
          logger.error(
            { topic },
            'streak reward forfeit skipped - event payload failed validation',
          );
          return;
        }
        if (!jobs) {
          logger.error({ topic }, 'streak reward forfeit dropped - job queue not bound yet');
          return;
        }
        const { userId, actorId, initiatedBy } = parsed.data;
        void jobs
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
            logger.error({ err, userId }, 'streak reward forfeit enqueue failed'),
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
    ctx.events.on('rg.self_exclusion.activated', autoPayUnclaimed('rg.self_exclusion.activated'));
    ctx.events.on('player.account.closed', autoPayUnclaimed('player.account.closed'));

    ctx.jobs.worker({
      queue: STREAK_CLOSE_QUEUE,
      schema: EmptyJobSchema,
      handler: async () => {
        if (!streaks) {
          logger.warn({}, 'streak close skipped - service not constructed');
          return;
        }
        const reset = await closeStreakDay(streaks, new Date());
        if (reset > 0) {
          logger.warn({ reset }, 'streak close reset players who missed their qualifying day');
        }
      },
    });

    ctx.jobs.worker({
      queue: STREAK_EXPIRE_QUEUE,
      schema: EmptyJobSchema,
      handler: async () => {
        if (!streakPayouts) {
          logger.warn({}, 'streak expiry skipped - service not constructed');
          return;
        }
        const expired = await expireDueStreakGrants(streakPayouts, new Date());
        if (expired > 0) {
          logger.info({ expired }, 'unclaimed streak rewards expired');
        }
      },
    });

    ctx.jobs.worker({
      queue: RACE_PAYOUT_QUEUE,
      schema: EmptyJobSchema,
      handler: async () => {
        if (!racePayouts) {
          logger.warn({}, 'race payout skipped - service not constructed');
          return;
        }
        await racePayouts.closeDue(new Date());
      },
    });

    ctx.jobs.worker({
      queue: RANK_CHALLENGE_PAYOUT_QUEUE,
      schema: EmptyJobSchema,
      handler: async () => {
        if (!rankChallengePayouts) {
          logger.warn({}, 'rank challenge payout skipped - service not constructed');
          return;
        }
        await rankChallengePayouts.settlePending();
      },
    });

    ctx.routers.add('promo-gamification', (c, options) => {
      const payoutCurrency = resolveWalletDefaultCurrency(optionalPort(c, PLATFORM_CONFIG)?.wallet);
      rankPayouts = createRankPayoutDeps(
        c.get(DRIZZLE),
        optionalPort(c, BONUS_GRANTS),
        optionalPort(c, LEDGER_PLAY_ELIGIBILITY),
        c.get(EXCHANGE_RATE_READER),
        c.get(WALLET_READER),
        c.get(EVENT_BUS),
        logger,
        promoConfig(c).rankPeriodic.basis,
      );
      streakPayouts = {
        drizzle: c.get(DRIZZLE),
        grants: optionalPort(c, BONUS_GRANTS),
        eligibility: playEligibilityOf(c),
        rates: c.get(EXCHANGE_RATE_READER),
        walletReader: c.get(WALLET_READER),
        audit: c.get(AUDIT_WRITER),
        events: c.get(EVENT_BUS),
        logger,
      };
      racePayouts = new RacePayoutService({
        drizzle: c.get(DRIZZLE),
        eligibility: playEligibilityOf(c),
        wallet: optionalPort(c, WALLET_COMMANDS),
        rates: c.get(EXCHANGE_RATE_READER),
        payoutCurrency,
        audit: c.get(AUDIT_WRITER),
        events: c.get(EVENT_BUS),
        logger,
        identity: c.get(IDENTITY_READER),
      });
      rankChallengePayouts = new RankChallengePayoutService(
        c.get(DRIZZLE),
        playEligibilityOf(c),
        optionalPort(c, WALLET_COMMANDS),
        c.get(EXCHANGE_RATE_READER),
        payoutCurrency,
        c.get(AUDIT_WRITER),
        c.get(EVENT_BUS),
        logger,
        c.get(IDENTITY_READER),
      );
      streaks = streakService(c);
      events = c.get(EVENT_BUS);
      const schedule = promoConfig(c);
      const referenceCurrency = resolveWalletReferenceCurrency(
        optionalPort(c, PLATFORM_CONFIG)?.wallet,
      );
      rakebackClaims = {
        drizzle: c.get(DRIZZLE),
        wallet: optionalPort(c, WALLET_COMMANDS),
        eligibility: optionalPort(c, LEDGER_PLAY_ELIGIBILITY),
        exclusions: optionalPort(c, RG_EXCLUSION_READER),
        rates: c.get(EXCHANGE_RATE_READER),
        referenceCurrency,
        claimMinimum: schedule.rakeback.claimMinimum,
        audit: c.get(AUDIT_WRITER),
        events: c.get(EVENT_BUS),
        logger,
        identity: c.get(IDENTITY_READER),
      };
      rankRewardClaims = {
        drizzle: c.get(DRIZZLE),
        wallet: optionalPort(c, WALLET_COMMANDS),
        eligibility: optionalPort(c, LEDGER_PLAY_ELIGIBILITY),
        exclusions: optionalPort(c, RG_EXCLUSION_READER),
        audit: c.get(AUDIT_WRITER),
        events: c.get(EVENT_BUS),
        logger,
        identity: c.get(IDENTITY_READER),
      };
      const jobQueue = c.get(JOB_QUEUE);
      jobs = jobQueue;
      if (options?.mounted !== false) {
        for (const [kind, cron] of [
          ['levelUp', schedule.ranks.payoutCron],
          ['daily', schedule.ranks.periodicCron],
          ['weekly', schedule.ranks.periodicCron],
          ['monthly', schedule.ranks.periodicCron],
        ] as const) {
          void jobQueue
            .schedule(RANK_PAYOUT_QUEUE, `promo-rank-payout.${kind}.cron`, { kind }, { cron })
            .catch((err: unknown) => logger.error({ err, kind }, 'rank payout schedule failed'));
        }
        void jobQueue
          .unschedule(STREAK_PAYOUT_QUEUE, 'promo-streak-payout.cron')
          .catch((err: unknown) => logger.error({ err }, 'streak payout unschedule failed'));
        void jobQueue
          .schedule(
            STREAK_ANNOUNCE_QUEUE,
            'promo-streak-announce.cron',
            {},
            { cron: STREAK_ANNOUNCE_CRON },
          )
          .catch((err: unknown) => logger.error({ err }, 'streak announcement schedule failed'));
        void jobQueue
          .schedule(
            STREAK_CLOSE_QUEUE,
            'promo-streak-close.cron',
            {},
            { cron: schedule.streaks.closeCron },
          )
          .catch((err: unknown) => logger.error({ err }, 'streak close schedule failed'));
        void jobQueue
          .schedule(
            STREAK_EXPIRE_QUEUE,
            'promo-streak-expire.cron',
            {},
            { cron: STREAK_EXPIRE_CRON },
          )
          .catch((err: unknown) => logger.error({ err }, 'streak expiry schedule failed'));
        void jobQueue
          .schedule(RACE_PAYOUT_QUEUE, 'promo-race-payout.cron', {}, { cron: RACE_PAYOUT_CRON })
          .catch((err: unknown) => logger.error({ err }, 'race payout schedule failed'));
        void jobQueue
          .schedule(
            RANK_CHALLENGE_PAYOUT_QUEUE,
            'promo-rank-challenge-payout.cron',
            {},
            { cron: RANK_CHALLENGE_PAYOUT_CRON },
          )
          .catch((err: unknown) => logger.error({ err }, 'rank challenge payout schedule failed'));
        void jobQueue
          .schedule(
            RANK_ANNOUNCE_QUEUE,
            'promo-rank-announce.cron',
            {},
            { cron: RANK_ANNOUNCE_CRON },
          )
          .catch((err: unknown) => logger.error({ err }, 'rank announcement schedule failed'));
        void jobQueue
          .schedule(
            RANK_PERIOD_PRUNE_QUEUE,
            'promo-rank-period-prune.cron',
            {},
            { cron: RANK_PERIOD_PRUNE_CRON },
          )
          .catch((err: unknown) => logger.error({ err }, 'rank period prune schedule failed'));
        void jobQueue
          .schedule(
            RAKEBACK_SWEEP_QUEUE,
            'promo-rakeback-sweep.cron',
            {},
            { cron: RAKEBACK_SWEEP_CRON },
          )
          .catch((err: unknown) => logger.error({ err }, 'rakeback sweep schedule failed'));
        void jobQueue
          .schedule(
            RAKEBACK_NOTIFY_QUEUE,
            'promo-rakeback-notify.cron',
            {},
            { cron: RAKEBACK_NOTIFY_CRON },
          )
          .catch((err: unknown) => logger.error({ err }, 'rakeback reminder schedule failed'));
      }

      return createGamificationRouter({
        ranks: rankService(c),
        admin: createRankAdminDeps(
          c.get(DRIZZLE),
          c.get(AUDIT_WRITER),
          promoConfig(c).rankPeriodic.basis,
        ),
        streaks,
        streakPayouts,
        streakAdmin: { drizzle: c.get(DRIZZLE), audit: c.get(AUDIT_WRITER) },
        races: raceService(c),
        raceAdmin: { drizzle: c.get(DRIZZLE), audit: c.get(AUDIT_WRITER) },
        rankChallenge: rankChallengeService(c),
        rankChallengeAdmin: {
          drizzle: c.get(DRIZZLE),
          audit: c.get(AUDIT_WRITER),
          identity: c.get(IDENTITY_READER),
        },
        rakebackClaims,
        rakebackAdmin: {
          drizzle: c.get(DRIZZLE),
          rates: c.get(EXCHANGE_RATE_READER),
          audit: c.get(AUDIT_WRITER),
          referenceCurrency,
        },
        rankRewards: rankRewardClaims,
        rateLimiter: optionalPort(c, RATE_LIMITER),
        adminGuard: c.get(ADMIN_GUARD),
      });
    });
  },
} as const satisfies Plugin<CoreTokenCatalog>;
