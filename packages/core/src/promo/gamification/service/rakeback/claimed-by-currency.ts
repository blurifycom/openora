import type { Uuid } from '@openora/core/contracts';
import { sql, eq, asc } from 'drizzle-orm';
import type { RakebackCurrencyAmount } from '../../contract/index.js';
import { promoRakebackClaimPayout } from '../../schema/index.js';
import type { Db } from './rakeback.types.js';

export async function claimedByCurrency(db: Db, userId: Uuid): Promise<RakebackCurrencyAmount[]> {
  return db
    .select({
      currency: promoRakebackClaimPayout.currency,
      amount: sql<string>`sum(${promoRakebackClaimPayout.amount})::text`,
    })
    .from(promoRakebackClaimPayout)
    .where(eq(promoRakebackClaimPayout.userId, userId))
    .groupBy(promoRakebackClaimPayout.currency)
    .orderBy(asc(promoRakebackClaimPayout.currency));
}
