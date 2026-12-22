import { inArray, asc, and, or, isNull, gt, sql, eq } from 'drizzle-orm';
import { type DrizzleTx, MONEY_ZERO, moneySubtract, moneyCompare } from '@openora/core/server';
import {
  type PromoGrant,
  promoGrantRound,
  promoGrant,
  promoGrantEntry,
} from '../../schema/index.js';
import type { RoundKey } from '../shared/bonus-locks.js';
import { roundWhere } from './read-round-stakes.js';
import { isPositive } from './split-across-grants.js';

export async function lockRoundGrants(tx: DrizzleTx, args: RoundKey): Promise<PromoGrant['id'][]> {
  const rows = await tx
    .selectDistinct({ grantId: promoGrantRound.grantId })
    .from(promoGrantRound)
    .where(roundWhere(args));
  const ids = rows.map((row) => row.grantId).sort();
  if (ids.length > 0) {
    await tx
      .select({ id: promoGrant.id })
      .from(promoGrant)
      .where(inArray(promoGrant.id, ids))
      .orderBy(asc(promoGrant.id))
      .for('update');
  }
  return ids;
}

export async function settleGrantRounds(
  tx: DrizzleTx,
  args: RoundKey,
  lockedGrantIds?: PromoGrant['id'][],
): Promise<PromoGrant['id'][]> {
  const grantIds = lockedGrantIds ?? (await lockRoundGrants(tx, args));
  if (grantIds.length === 0) {
    return [];
  }
  const rounds = await tx
    .select({
      id: promoGrantRound.id,
      grantId: promoGrantRound.grantId,
      progressPending: promoGrantRound.progressPending,
    })
    .from(promoGrantRound)
    .where(
      and(
        roundWhere(args),
        inArray(promoGrantRound.grantId, grantIds),
        or(isNull(promoGrantRound.settledAt), gt(promoGrantRound.progressPending, MONEY_ZERO)),
      ),
    )
    .orderBy(asc(promoGrantRound.grantId))
    .for('update');
  if (rounds.length === 0) {
    return [];
  }
  await tx
    .update(promoGrantRound)
    .set({
      settledAt: sql`coalesce(${promoGrantRound.settledAt}, now())`,
      progressPending: MONEY_ZERO,
    })
    .where(
      inArray(
        promoGrantRound.id,
        rounds.map((round) => round.id),
      ),
    );
  for (const round of rounds) {
    if (isPositive(round.progressPending)) {
      await creditWageringProgress(tx, args, {
        grantId: round.grantId,
        pending: round.progressPending,
      });
    }
  }
  return [...new Set(rounds.map((round) => round.grantId))].sort();
}

async function creditWageringProgress(
  tx: DrizzleTx,
  args: RoundKey,
  { grantId, pending }: { grantId: PromoGrant['id']; pending: string },
) {
  const [grant] = await tx
    .select({
      wageringRequired: promoGrant.wageringRequired,
      wageringProgress: promoGrant.wageringProgress,
      bonusBalance: promoGrant.bonusBalance,
    })
    .from(promoGrant)
    .where(and(eq(promoGrant.id, grantId), eq(promoGrant.status, 'active')));
  if (!grant) {
    return;
  }
  const headroom = moneySubtract(grant.wageringRequired, grant.wageringProgress);
  const credited = moneyCompare(pending, headroom) < 0 ? pending : headroom;
  if (!isPositive(credited)) {
    return;
  }
  await tx
    .update(promoGrant)
    .set({ wageringProgress: sql`${promoGrant.wageringProgress} + ${credited}::numeric` })
    .where(eq(promoGrant.id, grantId));
  await tx.insert(promoGrantEntry).values({
    grantId,
    userId: args.userId,
    currency: args.currency,
    type: 'progress',
    bonusAmount: MONEY_ZERO,
    wageringDelta: credited,
    balanceAfter: grant.bonusBalance,
    providerName: args.providerName,
    externalRoundId: args.externalRoundId,
  });
}
