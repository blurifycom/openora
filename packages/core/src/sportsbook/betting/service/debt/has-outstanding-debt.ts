import { and, eq, gt } from 'drizzle-orm';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import { type SportsbookPlayerDebtRow, sportsbookPlayerDebt } from '../../schema/index.js';

export async function hasOutstandingDebt(
  db: DrizzleDb | DrizzleTx,
  userId: SportsbookPlayerDebtRow['userId'],
): Promise<boolean> {
  const rows = await db
    .select({ id: sportsbookPlayerDebt.id })
    .from(sportsbookPlayerDebt)
    .where(and(eq(sportsbookPlayerDebt.userId, userId), gt(sportsbookPlayerDebt.outstanding, '0')))
    .limit(1);
  return rows.length > 0;
}
