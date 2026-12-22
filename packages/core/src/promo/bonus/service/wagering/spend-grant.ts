import { asc, sql, and, eq, inArray, isNull, gt } from 'drizzle-orm';
import type { Uuid, BonusWagerArgs } from '@openora/core/contracts';
import { type DrizzleTx, moneySubtract, MONEY_ZERO } from '@openora/core/server';
import { promoGrant, type PromoGrant, promoGrantRound } from '../../schema/index.js';
import type { FundSplit } from '../shared/fund-bucket.js';
import { isLiveGrantIn } from '../shared/is-live-grant-in.js';

export async function lockLiveGrants(tx: DrizzleTx, userId: Uuid, currency: string) {
  const rows = await tx
    .select({
      id: promoGrant.id,
      grantedAmount: promoGrant.grantedAmount,
      bonusBalance: promoGrant.bonusBalance,
      unlinkedCash: promoGrant.unlinkedCash,
      linkedCash: promoGrant.linkedCash,
      wageringRequired: promoGrant.wageringRequired,
      wageringProgress: promoGrant.wageringProgress,
      terms: promoGrant.terms,
      expiresAt: promoGrant.expiresAt,
      createdAt: promoGrant.createdAt,
    })
    .from(promoGrant)
    .where(isLiveGrantIn(userId, currency))
    .orderBy(asc(promoGrant.id))
    .for('update');
  return rows.toSorted(
    (a, b) =>
      a.expiresAt.getTime() - b.expiresAt.getTime() ||
      a.createdAt.getTime() - b.createdAt.getTime() ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

export async function spendGrant(
  tx: DrizzleTx,
  grantId: PromoGrant['id'],
  split: FundSplit,
  counters: { unlinked: string; linked: string },
) {
  const [row] = await tx
    .update(promoGrant)
    .set({
      bonusBalance: sql`${promoGrant.bonusBalance} - ${split.bonus}::numeric`,
      unlinkedCash: moneySubtract(counters.unlinked, split.unlinked),
      linkedCash: moneySubtract(counters.linked, split.linked),
    })
    .where(
      and(
        eq(promoGrant.id, grantId),
        sql`${promoGrant.bonusBalance} >= ${split.bonus}::numeric`,
        eq(promoGrant.status, 'active'),
      ),
    )
    .returning({ balanceAfter: promoGrant.bonusBalance });
  return row ?? null;
}

export async function openGrantRound(
  tx: DrizzleTx,
  args: BonusWagerArgs,
  { grantId, weighted }: { grantId: PromoGrant['id']; weighted: string },
) {
  await tx
    .insert(promoGrantRound)
    .values({
      grantId,
      userId: args.userId,
      currency: args.currency,
      providerName: args.providerName,
      externalRoundId: args.externalRoundId,
      progressPending: weighted,
    })
    .onConflictDoUpdate({
      target: [
        promoGrantRound.grantId,
        promoGrantRound.providerName,
        promoGrantRound.externalRoundId,
      ],
      set: {
        settledAt: null,
        progressPending: sql`${promoGrantRound.progressPending} + ${weighted}::numeric`,
      },
    });
}

export async function readPendingProgress(
  tx: DrizzleTx,
  grantIds: PromoGrant['id'][],
): Promise<Map<PromoGrant['id'], string>> {
  if (grantIds.length === 0) {
    return new Map();
  }
  const rows = await tx
    .select({
      grantId: promoGrantRound.grantId,
      pending: sql<string>`sum(${promoGrantRound.progressPending})`,
    })
    .from(promoGrantRound)
    .where(
      and(
        inArray(promoGrantRound.grantId, grantIds),
        isNull(promoGrantRound.settledAt),
        gt(promoGrantRound.progressPending, MONEY_ZERO),
      ),
    )
    .groupBy(promoGrantRound.grantId);
  return new Map(rows.map((row) => [row.grantId, row.pending]));
}
