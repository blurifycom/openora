import { eq, sql } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import type { RankChallengeClaim } from '../../contract/index.js';
import { promoRankChallengeClaim } from '../../schema/index.js';
import { withUsernames } from '../shared/with-usernames.js';
import type { RankChallengeAdminDeps } from './rank-challenge.types.js';
import { claimsQuery } from './claims-query.js';
import { toClaim } from './rank-challenge.mappers.js';

export async function markRankChallengeFulfilled(
  deps: RankChallengeAdminDeps,
  adminId: Uuid,
  tierId: Uuid,
  note: string,
): Promise<RankChallengeClaim> {
  const row = await deps.drizzle.db.transaction(async (tx) => {
    const [claim] = await tx
      .select()
      .from(promoRankChallengeClaim)
      .where(eq(promoRankChallengeClaim.tierId, tierId))
      .for('update');
    if (!claim) {
      throw new Error('rank challenge claim not found');
    }
    await tx
      .update(promoRankChallengeClaim)
      .set({
        physicalFulfilledAt: sql`now()`,
        physicalFulfilledBy: adminId,
        physicalFulfillmentNote: note,
      })
      .where(eq(promoRankChallengeClaim.tierId, tierId));
    await deps.audit.recordInTransaction(tx, {
      actorId: adminId,
      actorType: 'admin',
      action: 'promo.rankChallenge.fulfilled',
      resourceType: 'promo_rank_challenge_claim',
      resourceId: tierId,
      before: { physicalFulfilledAt: null },
      after: { physicalFulfilledAt: new Date().toISOString(), note },
    });
    const [row] = await claimsQuery(tx).where(eq(promoRankChallengeClaim.tierId, tierId));
    if (!row) {
      throw new Error('rank challenge claim vanished after update');
    }
    return row;
  });
  const [named] = await withUsernames(deps.identity, [row]);
  if (!named) {
    throw new Error('rank challenge claim winner is unknown to identity');
  }
  return toClaim(named);
}
