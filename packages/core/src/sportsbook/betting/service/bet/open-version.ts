import { eq } from 'drizzle-orm';
import type { SportsbookBetStatus } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type { SportsbookTransactionKind } from '../../contract/index.js';
import { type SportsbookBetRow, sportsbookBet } from '../../schema/index.js';
import type { SettleArgs, ReopenArgs, TxKey } from './bet.types.js';
import { transitionRefused } from './transition-refused.js';

export async function openVersion(
  tx: DrizzleTx,
  {
    bet,
    status,
    args,
    kind,
  }: {
    bet: SportsbookBetRow;
    status: SportsbookBetStatus;
    args: (SettleArgs | ReopenArgs) & TxKey;
    kind: SportsbookTransactionKind;
  },
): Promise<SportsbookBetRow> {
  const [current] = await tx.select().from(sportsbookBet).where(eq(sportsbookBet.id, bet.id));
  if (
    !current ||
    current.status !== status ||
    (args.expectedVersion !== undefined && current.version !== args.expectedVersion)
  ) {
    throw transitionRefused(args, kind, current ?? bet);
  }
  return current;
}
