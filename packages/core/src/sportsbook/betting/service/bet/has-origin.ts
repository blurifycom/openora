import { and, eq, or, isNull } from 'drizzle-orm';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import { sportsbookBetTransaction } from '../../schema/index.js';
import type { BetKey } from './bet.types.js';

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
