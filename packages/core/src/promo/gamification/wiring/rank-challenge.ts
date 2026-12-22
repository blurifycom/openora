import {
  type WagerTrackingCommands,
  AUDIT_WRITER,
  EXCHANGE_RATE_READER,
  IDENTITY_READER,
  queue,
  WALLET_COMMANDS,
  type JobQueueAdapter,
} from '@openora/core/contracts';
import { type DrizzleTx, DRIZZLE, EVENT_BUS, optionalPort } from '@openora/core/server';
import { recordChallengeWager } from '../service/rank-challenge/record-challenge-wager.js';
import type { RankChallengeDeps } from '../service/rank-challenge/rank-challenge.types.js';
import {
  createRankChallengePayoutService,
  type RankChallengePayoutService,
} from '../service/rank-challenge/rank-challenge-payout.service.js';
import {
  EmptyJobSchema,
  lateBound,
  gamificationLogger,
  payoutCurrencyOf,
  playEligibilityReader,
  type GamificationContainer,
  type GamificationPluginContext,
} from './shared.js';

const RANK_CHALLENGE_PAYOUT_QUEUE = queue('promo-rank-challenge-payout');
const RANK_CHALLENGE_PAYOUT_CRON = '*/1 * * * *';

export function rankChallengeWagerPort(deps: RankChallengeDeps): WagerTrackingCommands {
  return { recordWager: (tx: DrizzleTx, args) => recordChallengeWager(deps, tx, args) };
}

export const rankChallengeService = (c: GamificationContainer) => ({
  drizzle: c.get(DRIZZLE),
  rates: c.get(EXCHANGE_RATE_READER),
  logger: gamificationLogger,
  identity: c.get(IDENTITY_READER),
});

export function wireRankChallenge(ctx: GamificationPluginContext) {
  const payouts = lateBound<RankChallengePayoutService>();

  ctx.jobs.worker({
    queue: RANK_CHALLENGE_PAYOUT_QUEUE,
    schema: EmptyJobSchema,
    handler: async () => {
      const rankChallengePayouts = payouts.get();
      if (!rankChallengePayouts) {
        gamificationLogger.warn({}, 'rank challenge payout skipped - service not constructed');
        return;
      }
      await rankChallengePayouts.settlePending();
    },
  });

  return {
    bind: (c: GamificationContainer) => {
      payouts.set(
        createRankChallengePayoutService({
          drizzle: c.get(DRIZZLE),
          eligibility: playEligibilityReader(c),
          wallet: optionalPort(c, WALLET_COMMANDS),
          rates: c.get(EXCHANGE_RATE_READER),
          payoutCurrency: payoutCurrencyOf(c),
          audit: c.get(AUDIT_WRITER),
          events: c.get(EVENT_BUS),
          logger: gamificationLogger,
          identity: c.get(IDENTITY_READER),
        }),
      );
      return {
        rankChallenge: rankChallengeService(c),
        rankChallengeAdmin: {
          drizzle: c.get(DRIZZLE),
          audit: c.get(AUDIT_WRITER),
          identity: c.get(IDENTITY_READER),
        },
      };
    },
  };
}

export function scheduleRankChallengePayouts(jobs: JobQueueAdapter) {
  void jobs
    .schedule(
      RANK_CHALLENGE_PAYOUT_QUEUE,
      'promo-rank-challenge-payout.cron',
      {},
      { cron: RANK_CHALLENGE_PAYOUT_CRON },
    )
    .catch((err: unknown) =>
      gamificationLogger.error({ err }, 'rank challenge payout schedule failed'),
    );
}
