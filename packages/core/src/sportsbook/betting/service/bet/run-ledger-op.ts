import { type SportsbookLedgerOutcome, LedgerProjectionStaleError } from '@openora/core/contracts';
import { isUniqueConstraintViolation, type DrizzleDb, type DrizzleTx } from '@openora/core/server';
import { fileFinding } from '../shared/file-finding.js';
import { LedgerRaceLost, LedgerRefusal } from './bet.errors.js';
import type { LedgerDeps, LedgerResult } from './bet.types.js';
import { announceDebtChange } from '../debt/announce-debt-change.js';

export async function runLedgerOp(
  deps: LedgerDeps,
  op: () => Promise<LedgerResult>,
): Promise<SportsbookLedgerOutcome> {
  let result: LedgerResult;
  try {
    result = await op().catch((err: unknown) => {
      if (isUniqueConstraintViolation(err) || err instanceof LedgerRaceLost) {
        return op().catch((retryErr: unknown) => {
          throw retryErr instanceof LedgerRaceLost ? retryErr.refusal : retryErr;
        });
      }
      throw err;
    });
  } catch (err) {
    if (err instanceof LedgerProjectionStaleError) {
      return { status: 'refused', reason: 'player_blocked' };
    }
    if (!(err instanceof LedgerRefusal)) {
      throw err;
    }
    if (err.finding) {
      await fileFinding(deps.drizzle.db, err.finding);
    }
    return { status: 'refused', reason: err.reason };
  }
  return result.outcome;
}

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
