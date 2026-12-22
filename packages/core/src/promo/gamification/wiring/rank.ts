import type { RankDeps, RankPayoutDeps, RankRewardClaimDeps } from '../service/rank/rank.types.js';
import {
  type PlayerRankReader,
  type WagerTrackingCommands,
  AUDIT_WRITER,
  BONUS_GRANTS,
  EXCHANGE_RATE_READER,
  IDENTITY_READER,
  LEDGER_PLAY_ELIGIBILITY,
  queue,
  RG_EXCLUSION_READER,
  WALLET_COMMANDS,
  WALLET_READER,
  type JobQueueAdapter,
  type PromoConfig,
} from '@openora/core/contracts';
import {
  type DrizzleService,
  type DrizzleTx,
  DRIZZLE,
  EVENT_BUS,
  optionalPort,
} from '@openora/core/server';
import { closeRankRound } from '../service/rank/close-rank-round.js';
import { getRankName } from '../service/rank/get-rank-name.js';
import { recordRankSettledWager } from '../service/rank/record-rank-settled-wager.js';
import { recordRankWager } from '../service/rank/record-rank-wager.js';
import { recordRankWin } from '../service/rank/record-rank-win.js';
import { reopenRankSettledWager } from '../service/rank/reopen-rank-settled-wager.js';
import { reverseRankWager } from '../service/rank/reverse-rank-wager.js';
import * as z from 'zod';
import { RankPayoutKindSchema } from '../contract/index.js';
import { announceRankChanges } from '../service/rank/announce-rank-changes.js';
import { autoPayRankRewards } from '../service/rank/auto-pay-rank-rewards.js';
import { payPeriodicRankRewards } from '../service/rank/pay-periodic-rank-rewards.js';
import { pruneRoundWagers } from '../service/rank/prune-round-wagers.js';
import { pruneSettledPeriodWagers } from '../service/rank/prune-settled-period-wagers.js';
import { settleLevelUps } from '../service/rank/settle-level-ups.js';
import {
  AutoPayoutJobSchema,
  EmptyJobSchema,
  lateBound,
  gamificationLogger,
  promoConfig,
  type GamificationContainer,
  type GamificationPluginContext,
} from './shared.js';

export const RANK_REWARD_AUTO_PAYOUT_QUEUE = queue('promo-rank-reward-auto-payout');
const RANK_PAYOUT_QUEUE = queue('promo-rank-payout');
const RANK_ANNOUNCE_QUEUE = queue('promo-rank-announce');
const RANK_PERIOD_PRUNE_QUEUE = queue('promo-rank-period-prune');
const RANK_ANNOUNCE_CRON = '*/1 * * * *';
const RANK_PERIOD_PRUNE_CRON = '30 3 * * *';

const RankPayoutJobSchema = z.object({ kind: RankPayoutKindSchema });

export function rankWagerPort(deps: RankDeps): WagerTrackingCommands {
  return {
    recordWager: (tx: DrizzleTx, args) => recordRankWager(deps, tx, args),
    reverseWager: reverseRankWager,
    recordWin: (tx: DrizzleTx, args) => recordRankWin(deps, tx, args),
    recordSettledWager: (tx: DrizzleTx, args) => recordRankSettledWager(deps, tx, args),
    closeRound: (tx: DrizzleTx, args) => closeRankRound(deps, tx, args),
    reopenSettledWager: (tx: DrizzleTx, args) => reopenRankSettledWager(deps, tx, args),
  };
}

export function createPlayerRankReader(drizzle: DrizzleService): PlayerRankReader {
  return { getRankName: (userId) => getRankName({ drizzle }, userId) };
}

export const rankService = (c: GamificationContainer): RankDeps => ({
  drizzle: c.get(DRIZZLE),
  rates: c.get(EXCHANGE_RATE_READER),
  audit: c.get(AUDIT_WRITER),
  logger: gamificationLogger,
  periodicBasis: promoConfig(c).rankPeriodic.basis,
  progressBasis: promoConfig(c).ranks.progressBasis,
});

export function wireRankRewardAutoPayout(ctx: GamificationPluginContext) {
  const claims = lateBound<RankRewardClaimDeps>();

  ctx.jobs.worker({
    queue: RANK_REWARD_AUTO_PAYOUT_QUEUE,
    schema: AutoPayoutJobSchema,
    handler: async ({ payload }) => {
      const rankRewardClaims = claims.get();
      if (!rankRewardClaims) {
        throw new Error('promo-rank-reward-auto-payout: service not constructed');
      }
      await autoPayRankRewards(rankRewardClaims, payload.userId);
    },
  });

  return {
    claims: claims.get,
    bind: (c: GamificationContainer) => ({
      rankRewards: claims.set({
        drizzle: c.get(DRIZZLE),
        wallet: optionalPort(c, WALLET_COMMANDS),
        eligibility: optionalPort(c, LEDGER_PLAY_ELIGIBILITY),
        exclusions: optionalPort(c, RG_EXCLUSION_READER),
        audit: c.get(AUDIT_WRITER),
        events: c.get(EVENT_BUS),
        logger: gamificationLogger,
        identity: c.get(IDENTITY_READER),
      }),
    }),
  };
}

export function wireRankPayouts(ctx: GamificationPluginContext) {
  const payouts = lateBound<RankPayoutDeps>();

  ctx.jobs.worker({
    queue: RANK_PAYOUT_QUEUE,
    schema: RankPayoutJobSchema,
    handler: async ({ payload }) => {
      const rankPayouts = payouts.get();
      if (!rankPayouts) {
        gamificationLogger.warn(
          { kind: payload.kind },
          'rank payout skipped - service not constructed',
        );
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
      const rankPayouts = payouts.get();
      if (!rankPayouts) {
        gamificationLogger.warn({}, 'rank announcement skipped - service not constructed');
        return;
      }
      for (const change of await announceRankChanges(rankPayouts)) {
        rankPayouts.events.emit('promo.rank.changed', change);
      }
    },
  });

  ctx.jobs.worker({
    queue: RANK_PERIOD_PRUNE_QUEUE,
    schema: EmptyJobSchema,
    handler: async () => {
      const rankPayouts = payouts.get();
      if (!rankPayouts) {
        gamificationLogger.warn({}, 'rank period prune skipped - service not constructed');
        return;
      }
      const count = await pruneSettledPeriodWagers(rankPayouts);
      const rounds = await pruneRoundWagers(rankPayouts, new Date());
      gamificationLogger.info({ count, rounds }, 'rank period counters and round wagers pruned');
    },
  });

  return {
    bind: (c: GamificationContainer) => {
      payouts.set({
        drizzle: c.get(DRIZZLE),
        grants: optionalPort(c, BONUS_GRANTS),
        eligibility: optionalPort(c, LEDGER_PLAY_ELIGIBILITY),
        rates: c.get(EXCHANGE_RATE_READER),
        wallet: c.get(WALLET_READER),
        events: c.get(EVENT_BUS),
        logger: gamificationLogger,
        periodicBasis: promoConfig(c).rankPeriodic.basis,
      });
      return {
        ranks: rankService(c),
        admin: {
          drizzle: c.get(DRIZZLE),
          audit: c.get(AUDIT_WRITER),
          periodicBasis: promoConfig(c).rankPeriodic.basis,
        },
      };
    },
  };
}

export function scheduleRankPayouts(jobs: JobQueueAdapter, schedule: PromoConfig) {
  for (const [kind, cron] of [
    ['levelUp', schedule.ranks.payoutCron],
    ['daily', schedule.ranks.periodicCron],
    ['weekly', schedule.ranks.periodicCron],
    ['monthly', schedule.ranks.periodicCron],
  ] as const) {
    void jobs
      .schedule(RANK_PAYOUT_QUEUE, `promo-rank-payout.${kind}.cron`, { kind }, { cron })
      .catch((err: unknown) =>
        gamificationLogger.error({ err, kind }, 'rank payout schedule failed'),
      );
  }
}

export function scheduleRankHousekeeping(jobs: JobQueueAdapter) {
  void jobs
    .schedule(RANK_ANNOUNCE_QUEUE, 'promo-rank-announce.cron', {}, { cron: RANK_ANNOUNCE_CRON })
    .catch((err: unknown) =>
      gamificationLogger.error({ err }, 'rank announcement schedule failed'),
    );
  void jobs
    .schedule(
      RANK_PERIOD_PRUNE_QUEUE,
      'promo-rank-period-prune.cron',
      {},
      { cron: RANK_PERIOD_PRUNE_CRON },
    )
    .catch((err: unknown) =>
      gamificationLogger.error({ err }, 'rank period prune schedule failed'),
    );
}
