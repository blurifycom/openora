import type { DrizzleTx } from '@openora/core/server';
import { SPORTSBOOK_HOLD_SOURCE } from '../../contract/index.js';
import type { SportsbookPlayerDebtRow } from '../../schema/index.js';
import type { DebtDeps } from './debt.types.js';
import { hasOutstandingDebt } from './has-outstanding-debt.js';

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
