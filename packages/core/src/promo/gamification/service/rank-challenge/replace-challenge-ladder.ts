import { sql, inArray, eq } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { SetRankChallengeLadderInput } from '../../contract/index.js';
import { promoRankChallengeClaim, promoRankChallengeTier } from '../../schema/index.js';
import type { RankChallengeAdminDeps } from '../shared/deps.js';
import {
  RankChallengeLadderVersionConflictError,
  RankChallengeLadderCurrencyHeldError,
  RankChallengeLadderTierClaimedError,
} from './rank-challenge.errors.js';
import { toLadder } from './rank-challenge.mappers.js';
import type { UnnamedLadder } from './rank-challenge.types.js';

export async function replaceChallengeLadder(
  deps: RankChallengeAdminDeps,
  tx: DrizzleTx,
  adminId: Uuid,
  input: SetRankChallengeLadderInput,
): Promise<UnnamedLadder> {
  const before = await toLadder(tx, input.currency);
  if (before.version !== input.version) {
    throw new RankChallengeLadderVersionConflictError();
  }
  if (before.tiers.length > 0 && before.currency !== input.currency) {
    const [{ count }] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(promoRankChallengeClaim);
    if ((count ?? 0) > 0) {
      throw new RankChallengeLadderCurrencyHeldError();
    }
  }

  const kept = new Set(input.tiers.flatMap((t) => (t.id === undefined ? [] : [t.id])));
  const removed = before.tiers.filter((t) => !kept.has(t.id));
  const claimed = removed.filter((t) => t.winnerUserId !== null);
  if (claimed.length > 0) {
    throw new RankChallengeLadderTierClaimedError(claimed.map((t) => t.key));
  }
  if (removed.length > 0) {
    await tx.delete(promoRankChallengeTier).where(
      inArray(
        promoRankChallengeTier.id,
        removed.map((t) => t.id),
      ),
    );
  }

  for (const tier of input.tiers) {
    if (tier.id === undefined) {
      await tx.insert(promoRankChallengeTier).values({
        key: tier.key,
        name: tier.name,
        position: tier.position,
        currency: input.currency,
        wagerThreshold: tier.wagerThreshold,
        cashAmount: tier.cashAmount,
        physicalItem: tier.physicalItem,
      });
    } else {
      await tx
        .update(promoRankChallengeTier)
        .set({
          key: tier.key,
          name: tier.name,
          position: tier.position,
          currency: input.currency,
          wagerThreshold: tier.wagerThreshold,
          cashAmount: tier.cashAmount,
          physicalItem: tier.physicalItem,
        })
        .where(eq(promoRankChallengeTier.id, tier.id));
    }
  }

  const after = await toLadder(tx, input.currency);
  await deps.audit.recordInTransaction(tx, {
    actorId: adminId,
    actorType: 'admin',
    action: 'promo.rankChallenge.ladder.updated',
    resourceType: 'promo_rank_challenge_tier',
    resourceId: adminId,
    before,
    after,
  });
  return after;
}
