import type { Uuid, ExchangeRateReader } from '@openora/core/contracts';
import type {
  RakebackLiability,
  RakebackAccrualStatus,
  RakebackCurrencyAmount,
} from '../../contract/index.js';
import { priceRakeback } from './price-rakeback.js';
import type { Db } from './rakeback.types.js';
import { type SQL, eq, sql, and, asc } from 'drizzle-orm';
import { promoRakebackAccrual } from '../../schema/index.js';

async function rakebackByCurrency(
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

export async function unclaimedRakeback(
  db: Db,
  rates: ExchangeRateReader,
  referenceCurrency: string,
  userId?: Uuid,
): Promise<RakebackLiability> {
  return priceRakeback(
    db,
    rates,
    referenceCurrency,
    await rakebackByCurrency(db, 'accrued', userId),
  );
}
