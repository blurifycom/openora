import { and, eq } from 'drizzle-orm';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import { type SportsbookBetTransactionRow, sportsbookBetTransaction } from '../../schema/index.js';
import type { TxKey } from './bet.types.js';

export async function findStored(
  db: DrizzleDb | DrizzleTx,
  { provider, providerTxId }: TxKey,
): Promise<SportsbookBetTransactionRow | undefined> {
  const [row] = await db
    .select()
    .from(sportsbookBetTransaction)
    .where(
      and(
        eq(sportsbookBetTransaction.provider, provider),
        eq(sportsbookBetTransaction.providerTxId, providerTxId),
      ),
    );
  return row;
}
