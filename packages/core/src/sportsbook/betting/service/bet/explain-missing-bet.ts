import type { DrizzleDb } from '@openora/core/server';
import type { SportsbookTransactionKind } from '../../contract/index.js';
import { LedgerRefusal, transitionRefused } from './bet.errors.js';
import type { BetKey, TxKey } from './bet.types.js';
import { hasOrigin } from './find-bet.js';

export async function explainMissingBet(
  db: DrizzleDb,
  args: TxKey & BetKey,
  kind: SportsbookTransactionKind,
) {
  return (await hasOrigin(db, args))
    ? transitionRefused(args, kind, undefined)
    : new LedgerRefusal('bet_not_found');
}
