import type { Uuid } from '@openora/core/contracts';
import { type SQL, eq, sql, and, asc } from 'drizzle-orm';
import type { RakebackAccrualStatus, RakebackCurrencyAmount } from '../../contract/index.js';
import { promoRakebackAccrual } from '../../schema/index.js';
import type { Db } from './rakeback.types.js';

export async function rakebackByCurrency(
  db: Db,
  status: RakebackAccrualStatus,
  userId?: Uuid,
): Promise<RakebackCurrencyAmount[]> {
  const conditions: SQL[] = [eq(promoRakebackAccrual.status, status)];
  if (userId) {
    conditions.push(eq(promoRakebackAccrual.userId, userId));
  }
  return db
    .select({
      currency: promoRakebackAccrual.currency,
      amount: sql<string>`sum(${promoRakebackAccrual.amount})::text`,
    })
    .from(promoRakebackAccrual)
    .where(and(...conditions))
    .groupBy(promoRakebackAccrual.currency)
    .orderBy(asc(promoRakebackAccrual.currency));
}
