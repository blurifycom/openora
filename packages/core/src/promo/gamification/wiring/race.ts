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
import { recordRaceSettledWager } from '../service/race/record-race-settled-wager.js';
import { recordRaceWager } from '../service/race/record-race-wager.js';
import { reverseRaceSettledWager } from '../service/race/reverse-race-settled-wager.js';
import { reverseRaceWager } from '../service/race/reverse-race-wager.js';
import type { RaceDeps } from '../service/race/race.types.js';
import { RacePayoutService } from '../service/race/race-payout.service.js';
import {
  EmptyJobSchema,
  lateBound,
  gamificationLogger,
  payoutCurrencyOf,
  playEligibilityReader,
  type GamificationContainer,
  type GamificationPluginContext,
} from './shared.js';

const RACE_PAYOUT_QUEUE = queue('promo-race-payout');
const RACE_PAYOUT_CRON = '*/1 * * * *';

export function raceWagerPort(deps: RaceDeps): WagerTrackingCommands {
  return {
    recordWager: (tx: DrizzleTx, args) => recordRaceWager(deps, tx, args),
    recordSettledWager: (tx: DrizzleTx, args) => recordRaceSettledWager(deps, tx, args),
    reverseSettledWager: reverseRaceSettledWager,
    reverseWager: reverseRaceWager,
  };
}

export const raceService = (c: GamificationContainer) => ({
  drizzle: c.get(DRIZZLE),
  rates: c.get(EXCHANGE_RATE_READER),
  logger: gamificationLogger,
  identity: c.get(IDENTITY_READER),
});

export function wireRace(ctx: GamificationPluginContext) {
  const payouts = lateBound<RacePayoutService>();

  ctx.jobs.worker({
    queue: RACE_PAYOUT_QUEUE,
    schema: EmptyJobSchema,
    handler: async () => {
      const racePayouts = payouts.get();
      if (!racePayouts) {
        gamificationLogger.warn({}, 'race payout skipped - service not constructed');
        return;
      }
      await racePayouts.closeDue(new Date());
    },
  });

  return {
    bind: (c: GamificationContainer) => {
      payouts.set(
        new RacePayoutService({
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
        races: raceService(c),
        raceAdmin: { drizzle: c.get(DRIZZLE), audit: c.get(AUDIT_WRITER) },
      };
    },
  };
}

export function scheduleRacePayouts(jobs: JobQueueAdapter) {
  void jobs
    .schedule(RACE_PAYOUT_QUEUE, 'promo-race-payout.cron', {}, { cron: RACE_PAYOUT_CRON })
    .catch((err: unknown) => gamificationLogger.error({ err }, 'race payout schedule failed'));
}
