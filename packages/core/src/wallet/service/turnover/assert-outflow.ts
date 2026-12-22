import { type User, type TurnoverOutflow, TurnoverLockedError } from '@openora/core/contracts';
import type { DrizzleDb } from '@openora/core/server';
import { type WalletTurnoverDeps, turnoverOn } from './deps.js';
import { lockTurnoverRow, isMet } from './lock-turnover-row.js';
import { toSummary } from './turnover-summary.js';

export async function refusal(
  deps: WalletTurnoverDeps,
  tx: unknown,
  { userId, outflow }: { userId: User['id']; outflow: TurnoverOutflow },
): Promise<TurnoverLockedError | null> {
  if (!turnoverOn(deps)) {
    return null;
  }
  const row = await lockTurnoverRow(tx as DrizzleDb, userId);
  if (!row || isMet(deps, row)) {
    return null;
  }
  const { pivotCurrency, required, progress, remaining } = toSummary(deps, row);
  return new TurnoverLockedError(deps.deps.config.lockedMessage, {
    outflow,
    pivotCurrency,
    required,
    progress,
    remaining,
    pending: row.pendingCount > 0,
  });
}

export async function assertOutflow(
  deps: WalletTurnoverDeps,
  tx: unknown,
  args: { userId: User['id']; outflow: TurnoverOutflow },
): Promise<void> {
  const refused = await refusal(deps, tx, args);
  if (refused) {
    throw refused;
  }
}
