import { and, eq, isNull, sql } from 'drizzle-orm';
import type { BonusCompletion } from '@openora/core/contracts';
import { type DrizzleTx, moneyCompare, moneyAdd, MONEY_ZERO } from '@openora/core/server';
import {
  type PromoGrant,
  promoGrant,
  promoGrantRound,
  promoGrantEntry,
} from '../../schema/index.js';
import { completeGrant } from '../shared/complete-grant.js';
import { clampCounters, isDepleted } from '../shared/fund-bucket.js';
import type { WageringDeps } from '../shared/deps.js';
import { isPositive } from './split-across-grants.js';

export async function resolveGrants(
  deps: WageringDeps,
  tx: DrizzleTx,
  grantIds: PromoGrant['id'][],
  realBalance: string,
): Promise<BonusCompletion[]> {
  const completed: BonusCompletion[] = [];
  for (const grantId of grantIds) {
    const outcome = await resolveIdleGrant(deps, tx, grantId, realBalance);
    if (outcome !== null) {
      completed.push(outcome);
    }
  }
  return completed;
}

async function resolveIdleGrant(
  deps: WageringDeps,
  tx: DrizzleTx,
  grantId: PromoGrant['id'],
  realBalance: string,
): Promise<BonusCompletion | null> {
  const [grant] = await tx
    .select()
    .from(promoGrant)
    .where(and(eq(promoGrant.id, grantId), eq(promoGrant.status, 'active')))
    .for('update');
  if (!grant) {
    return null;
  }
  const [open] = await tx
    .select({ id: promoGrantRound.id })
    .from(promoGrantRound)
    .where(and(eq(promoGrantRound.grantId, grantId), isNull(promoGrantRound.settledAt)))
    .limit(1);
  if (open) {
    return null;
  }

  if (moneyCompare(grant.wageringProgress, grant.wageringRequired) >= 0) {
    return completeGrant(tx, grant);
  }

  const counters = clampCounters({
    real: realBalance,
    unlinked: grant.unlinkedCash,
    linked: grant.linkedCash,
  });
  const total = moneyAdd(grant.bonusBalance, moneyAdd(counters.unlinked, counters.linked));
  if (isDepleted(total, grant.terms.dustThreshold ?? MONEY_ZERO)) {
    await depleteGrant(deps, tx, grant, total);
  }
  return null;
}

async function depleteGrant(deps: WageringDeps, tx: DrizzleTx, grant: PromoGrant, total: string) {
  await tx
    .update(promoGrant)
    .set({
      status: 'depleted',
      bonusBalance: MONEY_ZERO,
      unlinkedCash: MONEY_ZERO,
      linkedCash: MONEY_ZERO,
      closedAt: sql`now()`,
    })
    .where(eq(promoGrant.id, grant.id));
  if (isPositive(grant.bonusBalance)) {
    await tx.insert(promoGrantEntry).values({
      grantId: grant.id,
      userId: grant.userId,
      currency: grant.currency,
      type: 'forfeit',
      bonusAmount: `-${grant.bonusBalance}`,
      balanceAfter: MONEY_ZERO,
    });
  }
  await deps.audit.recordInTransaction(tx, {
    actorType: 'system',
    action: 'promo.bonus.depleted',
    resourceType: 'promo_grant',
    resourceId: grant.id,
    before: {
      status: grant.status,
      bonusBalance: grant.bonusBalance,
      linkedCash: grant.linkedCash,
      unlinkedCash: grant.unlinkedCash,
      wageringProgress: grant.wageringProgress,
    },
    after: {
      userId: grant.userId,
      status: 'depleted',
      remaining: total,
      dustThreshold: grant.terms.dustThreshold ?? MONEY_ZERO,
    },
  });
}
