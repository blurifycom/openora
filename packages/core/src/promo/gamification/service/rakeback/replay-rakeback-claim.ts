import { and, eq, asc } from 'drizzle-orm';
import type { Uuid } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { promoRakebackClaim, promoRakebackClaimPayout } from '../../schema/index.js';

export async function replayRakebackClaim(tx: DrizzleTx, userId: Uuid, idempotencyKey: string) {
  const [claim] = await tx
    .select({ id: promoRakebackClaim.id })
    .from(promoRakebackClaim)
    .where(
      and(
        eq(promoRakebackClaim.userId, userId),
        eq(promoRakebackClaim.idempotencyKey, idempotencyKey),
      ),
    );
  if (!claim) {
    throw new Error('rakeback claim vanished after its idempotency conflict');
  }
  const paid = await tx
    .select({
      currency: promoRakebackClaimPayout.currency,
      amount: promoRakebackClaimPayout.amount,
    })
    .from(promoRakebackClaimPayout)
    .where(eq(promoRakebackClaimPayout.claimId, claim.id))
    .orderBy(asc(promoRakebackClaimPayout.currency));
  return {
    userId,
    claimId: claim.id,
    paid: paid.map((row) => ({ ...row, transactionId: null })),
  };
}
