import type { DrizzleTx } from '@openora/core/server';
import type { DebtChange, DebtMove } from '../shared/shared.types.js';
import type { DebtDeps } from './debt.types.js';

export async function announceDebtChange(
  deps: DebtDeps,
  tx: DrizzleTx,
  change: DebtChange,
  moves: DebtMove[] = [],
): Promise<void> {
  await deps.events.emitInTransaction(tx, 'sportsbook.debt.changed', {
    debtId: change.debt.id,
    userId: change.debt.userId,
    currency: change.debt.currency,
    cause: change.cause,
    amount: change.amount,
    outstanding: change.debt.outstanding,
    actorId: change.actor?.userId ?? null,
    auditRecorded: true,
  });
  if (moves.length === 0) {
    return;
  }
  const playerId = await deps.identity.getPlayerIdByUserId(change.debt.userId, tx);
  for (const move of moves) {
    await deps.events.emitInTransaction(tx, 'wallet.balance.changed', {
      userId: change.debt.userId,
      playerId,
      ...move,
      currency: change.debt.currency,
      direction: 'debit',
    });
  }
}
