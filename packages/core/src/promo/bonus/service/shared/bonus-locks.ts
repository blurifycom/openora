import { and, eq } from 'drizzle-orm';
import type {
  BonusCloseRoundArgs,
  BonusGrantSource,
  GrantConcurrencyMode,
} from '@openora/core/contracts';
import { type DrizzleTx, withAdvisoryXactLock } from '@openora/core/server';
import { promoGrant } from '../../schema/index.js';

export type GrantSlot = { userId: string; currency: string; source: BonusGrantSource };

export type RoundKey = Pick<
  BonusCloseRoundArgs,
  'userId' | 'currency' | 'providerName' | 'externalRoundId'
>;

export const bonusLocks = {
  grantSlot: ({ userId, currency }: Pick<GrantSlot, 'userId' | 'currency'>) =>
    `promo-grant-slot:${userId}:${currency}`,
  roundSettle: (round: RoundKey) =>
    `promo-round-settle:${round.userId}:${round.providerName}:${round.currency}:${round.externalRoundId}`,
};

export function withGrantSlotLock<T>(
  tx: DrizzleTx,
  mode: GrantConcurrencyMode,
  slot: Pick<GrantSlot, 'userId' | 'currency'>,
  fn: () => Promise<T>,
): Promise<T> {
  if (mode === 'multiple') {
    return fn();
  }
  return withAdvisoryXactLock(tx, bonusLocks.grantSlot(slot), fn);
}

export async function isSlotTaken(
  tx: DrizzleTx,
  mode: GrantConcurrencyMode,
  slot: GrantSlot,
): Promise<boolean> {
  if (mode === 'multiple') {
    return false;
  }
  const [row] = await tx
    .select({ id: promoGrant.id })
    .from(promoGrant)
    .where(
      and(
        eq(promoGrant.userId, slot.userId),
        eq(promoGrant.currency, slot.currency),
        eq(promoGrant.status, 'active'),
        mode === 'per_source' ? eq(promoGrant.source, slot.source) : undefined,
      ),
    )
    .limit(1);
  return row !== undefined;
}
