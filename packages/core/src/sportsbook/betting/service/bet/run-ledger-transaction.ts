import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import { announceDebtChange } from '../debt/announce-debt-change.js';
import type { LedgerDeps, LedgerResult } from './bet.types.js';

export function runLedgerTransaction(
  deps: LedgerDeps,
  db: DrizzleDb,
  body: (tx: DrizzleTx) => Promise<LedgerResult>,
): Promise<LedgerResult> {
  return db.transaction(async (tx) => {
    const result = await body(tx);
    const { userId, moves = [], announce, debt } = result;
    if (userId) {
      const playerId = await deps.identity.getPlayerIdByUserId(userId, tx);
      for (const move of moves) {
        await deps.events.emitInTransaction(tx, 'wallet.balance.changed', {
          userId,
          playerId,
          ...move,
        });
      }
      await announce?.(playerId);
      if (debt) {
        await announceDebtChange(deps.debts, tx, debt);
      }
    }
    return result;
  });
}
