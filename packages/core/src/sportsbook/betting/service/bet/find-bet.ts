import { and, eq, or, isNull } from 'drizzle-orm';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import {
  type SportsbookBetRow,
  sportsbookBet,
  type SportsbookBetTransactionRow,
  sportsbookBetTransaction,
} from '../../schema/index.js';
import type { BetKey, TxKey } from './bet.types.js';

export async function findBet(
  db: DrizzleDb | DrizzleTx,
  { provider, providerBetId }: BetKey,
): Promise<SportsbookBetRow | undefined> {
  const [row] = await db
    .select()
    .from(sportsbookBet)
    .where(
      and(eq(sportsbookBet.provider, provider), eq(sportsbookBet.providerBetId, providerBetId)),
    );
  return row;
}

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

export async function hasOrigin(
  db: DrizzleDb | DrizzleTx,
  { provider, providerBetId }: BetKey,
): Promise<boolean> {
  const rows = await db
    .select({ id: sportsbookBetTransaction.id })
    .from(sportsbookBetTransaction)
    .where(
      and(
        eq(sportsbookBetTransaction.provider, provider),
        eq(sportsbookBetTransaction.providerBetId, providerBetId),
        or(eq(sportsbookBetTransaction.kind, 'reserve'), isNull(sportsbookBetTransaction.betId)),
      ),
    )
    .limit(1);
  return rows.length > 0;
}
