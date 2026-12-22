import { asc, inArray, eq } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import { type DrizzleTx, uniqueConstraintName } from '@openora/core/server';
import type { SetRankLadderInput } from '../../contract/index.js';
import { promoRankTier, promoPlayerRank } from '../../schema/index.js';
import { RANK_TIER_COLUMNS, readPeriodicPayout, toRankLadder } from './rank.mappers.js';
import type { RankAdminDeps } from './rank.types.js';
import { assertKnownTiers } from './assert-known-tiers.js';
import { assertLadderHolds } from './assert-ladder-holds.js';
import {
  RankTierHeldError,
  RankLadderCurrencyHeldError,
  RankLadderInvalidError,
  RankTierKeyTakenError,
} from './rank.errors.js';

export async function setRankLadder(deps: RankAdminDeps, adminId: Uuid, input: SetRankLadderInput) {
  return deps.drizzle.db.transaction(async (tx) => {
    const locked = await tx
      .select({ ...RANK_TIER_COLUMNS, currency: promoRankTier.currency })
      .from(promoRankTier)
      .orderBy(asc(promoRankTier.position))
      .for('update');
    const [lowest] = locked;
    const periodicPayout = await readPeriodicPayout(tx);
    const before = toRankLadder(
      lowest?.currency ?? input.currency,
      locked,
      deps.periodicBasis,
      periodicPayout,
    );

    assertKnownTiers(new Set(locked.map((tier) => tier.id)), input.tiers);
    assertLadderHolds(input.tiers);
    if (lowest && lowest.currency !== input.currency) {
      await assertNobodyWagered(tx);
    }

    const kept = new Set(input.tiers.flatMap((tier) => (tier.id === undefined ? [] : [tier.id])));
    const removed = locked.filter((tier) => !kept.has(tier.id)).map((tier) => tier.id);
    if (removed.length > 0) {
      await assertNobodyHolds(tx, removed);
      await tx.delete(promoRankTier).where(inArray(promoRankTier.id, removed));
    }

    await writeTiers(tx, input);

    const saved = await tx
      .select({ ...RANK_TIER_COLUMNS, currency: promoRankTier.currency })
      .from(promoRankTier)
      .orderBy(asc(promoRankTier.position));
    const ladder = toRankLadder(input.currency, saved, deps.periodicBasis, periodicPayout);
    await deps.audit.recordInTransaction(tx, {
      actorId: adminId,
      actorType: 'admin',
      action: 'promo.rank_ladder.set',
      resourceType: 'promo_rank_tier',
      resourceId: null,
      before: { tiers: before.tiers },
      after: { tiers: ladder.tiers },
    });
    return ladder;
  });
}

async function assertNobodyHolds(tx: DrizzleTx, tierIds: readonly string[]) {
  const [held] = await tx
    .select({ tierId: promoPlayerRank.tierId })
    .from(promoPlayerRank)
    .where(inArray(promoPlayerRank.tierId, [...tierIds]))
    .limit(1);
  if (held) {
    throw new RankTierHeldError();
  }
}

async function assertNobodyWagered(tx: DrizzleTx) {
  const [wagered] = await tx.select({ id: promoPlayerRank.id }).from(promoPlayerRank).limit(1);
  if (wagered) {
    throw new RankLadderCurrencyHeldError();
  }
}

async function writeTiers(tx: DrizzleTx, input: SetRankLadderInput) {
  try {
    for (const [position, tier] of input.tiers.entries()) {
      const values = { ...tier, position, currency: input.currency };
      if (tier.id === undefined) {
        await tx.insert(promoRankTier).values(values);
        continue;
      }
      await tx.update(promoRankTier).set(values).where(eq(promoRankTier.id, tier.id));
    }
  } catch (err) {
    if (uniqueConstraintName(err) === 'promo_rank_tier_total_percent') {
      throw new RankLadderInvalidError(
        'rakeback and the bonus percents of a tier add up to at most 100',
      );
    }
    if (uniqueConstraintName(err) === null) {
      throw err;
    }
    throw new RankTierKeyTakenError();
  }
}
