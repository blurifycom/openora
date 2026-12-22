import { and, eq } from 'drizzle-orm';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import { type SportsbookBetRow, sportsbookBet } from '../../schema/index.js';
import type { BetKey } from './bet.types.js';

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
