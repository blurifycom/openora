import type { DrizzleTx, DrizzleDb } from '@openora/core/server';
import { SPORTSBOOK_HOLD_SOURCE } from '../../contract/index.js';
import { type SportsbookPlayerDebtRow, sportsbookPlayerDebt } from '../../schema/index.js';
import type { DebtDeps } from './debt.types.js';
import { and, eq, gt } from 'drizzle-orm';

async function hasOutstandingDebt(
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

export async function releaseHoldIfClear(
  deps: DebtDeps,
  tx: DrizzleTx,
  userId: SportsbookPlayerDebtRow['userId'],
): Promise<boolean> {
  if (await hasOutstandingDebt(tx, userId)) {
    return true;
  }
  await deps.wallet.releaseWithdrawalHold(tx, { userId, source: SPORTSBOOK_HOLD_SOURCE });
  return false;
}
