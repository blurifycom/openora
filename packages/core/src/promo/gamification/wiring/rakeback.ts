import type { RakebackDeps, RakebackClaimDeps } from '../service/rakeback/rakeback.types.js';
import {
  type WagerTrackingCommands,
  AUDIT_WRITER,
  EXCHANGE_RATE_READER,
  IDENTITY_READER,
  LEDGER_PLAY_ELIGIBILITY,
  PLATFORM_CONFIG,
  queue,
  resolveWalletReferenceCurrency,
  RG_EXCLUSION_READER,
  WALLET_COMMANDS,
  type JobQueueAdapter,
} from '@openora/core/contracts';
import {
  type DrizzleTx,
  DRIZZLE,
  EVENT_BUS,
  optionalPort,
  mapConcurrent,
} from '@openora/core/server';
import { recordRakebackSettledWager } from '../service/rakeback/record-rakeback-settled-wager.js';
import { recordRakebackWager } from '../service/rakeback/record-rakeback-wager.js';
import { reverseRakebackSettledWager } from '../service/rakeback/reverse-rakeback-settled-wager.js';
import { reverseRakebackWager } from '../service/rakeback/reverse-rakeback-wager.js';
import type { RankRewardClaimDeps } from '../service/rank/rank.types.js';
import { rakebackLiabilityTool } from '../contract/index.js';
import { autoPayRakeback } from '../service/rakeback/auto-pay-rakeback.js';
import { findRakebackDueForAutoPayout } from '../service/rakeback/find-rakeback-due-for-auto-payout.js';
import { notifyClaimableRakeback } from '../service/rakeback/notify-claimable-rakeback.js';
import { RakebackClaimConflictError } from '../service/rakeback/rakeback.errors.js';
import { reportRakebackLiability } from '../service/rakeback/report-rakeback-liability.js';
import { autoPayRankRewards } from '../service/rank/auto-pay-rank-rewards.js';
import { findRankRewardsDueForAutoPayout } from '../service/rank/find-rank-rewards-due-for-auto-payout.js';
import { RANK_REWARD_AUTO_PAYOUT_QUEUE } from './rank.js';
import {
  AutoPayoutJobSchema,
  EmptyJobSchema,
  FORFEIT_JOB_RETRY,
  lateBound,
  gamificationLogger,
  promoConfig,
  type GamificationContainer,
  type GamificationPluginContext,
} from './shared.js';

const RAKEBACK_AUTO_PAYOUT_QUEUE = queue('promo-rakeback-auto-payout');
const RAKEBACK_SWEEP_QUEUE = queue('promo-rakeback-sweep');
const RAKEBACK_NOTIFY_QUEUE = queue('promo-rakeback-notify');
const RAKEBACK_SWEEP_CRON = '25 4 * * *';
const RAKEBACK_NOTIFY_CRON = '11 * * * *';

export function rakebackWagerPort(deps: RakebackDeps): WagerTrackingCommands {
  return {
    recordWager: (tx: DrizzleTx, args) => recordRakebackWager(deps, tx, args),
    recordSettledWager: (tx: DrizzleTx, args) => recordRakebackSettledWager(deps, tx, args),
    reopenSettledWager: reverseRakebackWager,
    reverseSettledWager: (tx: DrizzleTx, args) => reverseRakebackSettledWager(deps, tx, args),
    reverseWager: reverseRakebackWager,
  };
}

export const rakebackService = (c: GamificationContainer): RakebackDeps => ({
  getWallet: () => optionalPort(c, WALLET_COMMANDS),
  logger: gamificationLogger,
  audit: c.get(AUDIT_WRITER),
  settings: promoConfig(c).rakeback,
  periodicBasis: promoConfig(c).rankPeriodic.basis,
});

export function wireRakebackLiabilityTool(ctx: GamificationPluginContext) {
  ctx.mcp.tool(rakebackLiabilityTool, (c) => {
    const liability = { drizzle: c.get(DRIZZLE) };
    return (input) => reportRakebackLiability(liability, input);
  });
}

export function wireRakebackAutoPayout(ctx: GamificationPluginContext) {
  const claims = lateBound<RakebackClaimDeps>();

  ctx.jobs.worker({
    queue: RAKEBACK_AUTO_PAYOUT_QUEUE,
    schema: AutoPayoutJobSchema,
    handler: async ({ payload }) => {
      const rakebackClaims = claims.get();
      if (!rakebackClaims) {
        throw new Error('promo-rakeback-auto-payout: service not constructed');
      }
      await autoPayRakeback(rakebackClaims, payload.userId);
    },
  });

  return {
    claims: claims.get,
    bind: (c: GamificationContainer) => {
      const schedule = promoConfig(c);
      const referenceCurrency = resolveWalletReferenceCurrency(
        optionalPort(c, PLATFORM_CONFIG)?.wallet,
      );
      return {
        rakebackClaims: claims.set({
          drizzle: c.get(DRIZZLE),
          wallet: optionalPort(c, WALLET_COMMANDS),
          eligibility: optionalPort(c, LEDGER_PLAY_ELIGIBILITY),
          exclusions: optionalPort(c, RG_EXCLUSION_READER),
          rates: c.get(EXCHANGE_RATE_READER),
          referenceCurrency,
          claimMinimum: schedule.rakeback.claimMinimum,
          audit: c.get(AUDIT_WRITER),
          events: c.get(EVENT_BUS),
          logger: gamificationLogger,
          identity: c.get(IDENTITY_READER),
        }),
        rakebackAdmin: {
          drizzle: c.get(DRIZZLE),
          rates: c.get(EXCHANGE_RATE_READER),
          audit: c.get(AUDIT_WRITER),
          referenceCurrency,
        },
      };
    },
  };
}

async function sweepRakeback(claims: RakebackClaimDeps) {
  const due = await findRakebackDueForAutoPayout(claims);
  const failures = await mapConcurrent(due, 1, (userId) =>
    autoPayRakeback(claims, userId).then(
      () => [],
      (err: unknown) => {
        if (err instanceof RakebackClaimConflictError) {
          gamificationLogger.info({ userId }, 'rakeback sweep payout raced another payout');
          return [];
        }
        gamificationLogger.error({ err, userId }, 'rakeback sweep payout failed');
        return [err];
      },
    ),
  );
  return failures.flat();
}

async function sweepRankRewards(claims: RankRewardClaimDeps): Promise<unknown[]> {
  try {
    const due = await findRankRewardsDueForAutoPayout(claims);
    const failures = await mapConcurrent(due, 1, (userId) =>
      autoPayRankRewards(claims, userId).then(
        () => [],
        (err: unknown) => {
          gamificationLogger.error({ err, userId }, 'rank reward sweep payout failed');
          return [err];
        },
      ),
    );
    return failures.flat();
  } catch (err) {
    gamificationLogger.error({ err }, 'rank reward sweep could not list who is due');
    return [err];
  }
}

export function wireRakebackSweeps(
  ctx: GamificationPluginContext,
  rakebackClaimsRef: () => RakebackClaimDeps | null,
  rankRewardClaimsRef: () => RankRewardClaimDeps | null,
) {
  ctx.jobs.worker({
    queue: RAKEBACK_SWEEP_QUEUE,
    schema: EmptyJobSchema,
    handler: async () => {
      const rakebackClaims = rakebackClaimsRef();
      const rankRewardClaims = rankRewardClaimsRef();
      if (!rakebackClaims || !rankRewardClaims) {
        gamificationLogger.warn({}, 'rakeback sweep skipped - service not constructed');
        return;
      }
      const failures = [
        ...(await sweepRakeback(rakebackClaims)),
        ...(await sweepRankRewards(rankRewardClaims)),
      ];
      if (failures.length > 0) {
        throw new AggregateError(failures, `rakeback sweep: ${failures.length} payouts failed`);
      }
    },
  });

  ctx.jobs.worker({
    queue: RAKEBACK_NOTIFY_QUEUE,
    schema: EmptyJobSchema,
    handler: async () => {
      const rakebackClaims = rakebackClaimsRef();
      if (!rakebackClaims) {
        gamificationLogger.warn({}, 'rakeback reminder skipped - service not constructed');
        return;
      }
      await notifyClaimableRakeback(rakebackClaims, (claimable) =>
        rakebackClaims.events?.emit('promo.rakeback.claimable', claimable),
      );
    },
  });
}

export function wireExitAutoPayout(ctx: GamificationPluginContext) {
  const jobs = lateBound<JobQueueAdapter>();

  for (const topic of ['rg.self_exclusion.activated', 'player.account.closed'] as const) {
    ctx.events.on(topic, ({ userId }) => {
      const queueClient = jobs.get();
      if (!queueClient) {
        gamificationLogger.error({ topic }, 'auto-payout dropped - job queue not bound yet');
        return;
      }
      for (const queueName of [RAKEBACK_AUTO_PAYOUT_QUEUE, RANK_REWARD_AUTO_PAYOUT_QUEUE]) {
        void queueClient
          .enqueue(queueName, { userId }, FORFEIT_JOB_RETRY)
          .catch((err: unknown) =>
            gamificationLogger.error(
              { err, userId, queue: queueName },
              'auto-payout enqueue failed',
            ),
          );
      }
    });
  }

  return { bindJobs: jobs.set };
}

export function scheduleRakebackSweeps(jobs: JobQueueAdapter) {
  void jobs
    .schedule(RAKEBACK_SWEEP_QUEUE, 'promo-rakeback-sweep.cron', {}, { cron: RAKEBACK_SWEEP_CRON })
    .catch((err: unknown) => gamificationLogger.error({ err }, 'rakeback sweep schedule failed'));
  void jobs
    .schedule(
      RAKEBACK_NOTIFY_QUEUE,
      'promo-rakeback-notify.cron',
      {},
      { cron: RAKEBACK_NOTIFY_CRON },
    )
    .catch((err: unknown) =>
      gamificationLogger.error({ err }, 'rakeback reminder schedule failed'),
    );
}
