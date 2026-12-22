import type { Uuid } from '@openora/core/contracts';
import {
  moneyCompare,
  findOneOrThrow,
  type DrizzleTx,
  withAdvisoryXactLocks,
} from '@openora/core/server';
import type { SetRankConfigInput, RankConfig } from '../../contract/index.js';
import { promoRankConfig, promoRankPeriodPayout } from '../../schema/index.js';
import { RANK_PERIOD_KINDS } from './rank-period-kinds.js';
import { lastCompletePeriod } from './last-complete-period.js';
import { periodLockKey } from './period-lock-key.js';
import type { RankAdminDeps } from './rank.types.js';
import { RankConfigInvalidError } from './rank.errors.js';
import { RANK_CONFIG_COLUMNS } from './rank.mappers.js';

const MAX_WAGERING_MULTIPLIER = '1000';

const dedupe = <T>(list: readonly T[] | undefined) => (list ? [...new Set(list)] : undefined);

export async function setRankConfig(
  deps: RankAdminDeps,
  adminId: Uuid,
  input: SetRankConfigInput,
): Promise<RankConfig> {
  for (const terms of Object.values(input.rewards)) {
    if (!('wageringMultiplier' in terms)) {
      continue;
    }
    if (moneyCompare(terms.wageringMultiplier, MAX_WAGERING_MULTIPLIER) > 0) {
      throw new RankConfigInvalidError(
        `a wagering multiplier is at most ${MAX_WAGERING_MULTIPLIER}`,
      );
    }
  }
  const config = {
    eligibleProducts: [...new Set(input.eligibleProducts)],
    rakebackEligibleProducts: dedupe(input.rakebackEligibleProducts),
    rankChallengeEligibleProducts: dedupe(input.rankChallengeEligibleProducts),
    rewards: input.rewards,
    payoutAnchors: input.payoutAnchors,
    payoutCurrency: input.payoutCurrency ?? null,
    payInPlayerCurrency: input.payInPlayerCurrency,
    periodicRequiresActivity: input.periodicRequiresActivity,
    periodicMinimumWager: input.periodicMinimumWager,
  };
  return deps.drizzle.db.transaction(async (tx) => {
    const [before] = await tx.select(RANK_CONFIG_COLUMNS).from(promoRankConfig).for('update');
    if (before) {
      const [{ paidThrough } = { paidThrough: {} }] = await tx
        .select({ paidThrough: promoRankConfig.paidThrough })
        .from(promoRankConfig);
      await pinSwitchedPeriods(tx, before.rewards, paidThrough, input);
    }
    const saved = findOneOrThrow(
      await tx
        .insert(promoRankConfig)
        .values({ ...config, updatedBy: adminId })
        .onConflictDoUpdate({
          target: promoRankConfig.singletonKey,
          set: { ...config, updatedBy: adminId },
        })
        .returning(RANK_CONFIG_COLUMNS),
      new Error('rank config upsert returned no row'),
    );
    await deps.audit.recordInTransaction(tx, {
      actorId: adminId,
      actorType: 'admin',
      action: 'promo.rank_config.set',
      resourceType: 'promo_rank_config',
      resourceId: null,
      before: before ?? null,
      after: saved,
    });
    return saved;
  });
}

async function pinSwitchedPeriods(
  tx: DrizzleTx,
  rewards: RankConfig['rewards'],
  paidThrough: Partial<Record<string, string>>,
  input: SetRankConfigInput,
) {
  const now = new Date();
  for (const kind of RANK_PERIOD_KINDS) {
    const was = rewards[kind];
    const next = input.rewards[kind];
    if (!was || (next && (was.payout === 'claim') === (next.payout === 'claim'))) {
      continue;
    }
    const period = lastCompletePeriod(kind, now, input.payoutAnchors);
    const settled = paidThrough[kind];
    if (settled !== undefined && new Date(settled) >= period.end) {
      continue;
    }
    await withAdvisoryXactLocks(tx, [periodLockKey(kind, period.sourceRef)], () =>
      tx
        .insert(promoRankPeriodPayout)
        .values({ kind, periodKey: period.sourceRef, terms: was })
        .onConflictDoNothing(),
    );
  }
}
