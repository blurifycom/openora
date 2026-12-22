import { type SQL, sql, and, eq } from 'drizzle-orm';
import type { User } from '@openora/core/contracts';
import type { DrizzleDb } from '@openora/core/server';
import { walletTransaction, walletTurnover } from '../../schema/index.js';
import type { RoundSums, TurnoverRound } from '../turnover/turnover.types.js';

export function afterLastClear(userId: User['id']): SQL {
  return sql`${walletTransaction.createdAt} > coalesce((select ${walletTurnover.clearedAt} from ${walletTurnover} where ${walletTurnover.userId} = ${userId}), '-infinity')`;
}

export async function roundSums(
  db: DrizzleDb,
  userId: User['id'],
  scope: SQL | undefined,
): Promise<RoundSums> {
  const t = walletTransaction;
  const isBet = sql`${t.type} = 'bet' and ${t.direction} = 'debit'`;
  const afterClear = afterLastClear(userId);
  const [sums] = await db
    .select({
      counted: sql<string>`coalesce(sum(${t.turnoverContribution}) filter (where ${isBet} and ${t.turnoverState} = 'counted' and ${afterClear}), 0)`,
      deferred: sql<string>`coalesce(sum(${t.turnoverContribution}) filter (where ${isBet} and ${t.turnoverState} = 'deferred' and ${afterClear}), 0)`,
      reversed: sql<string>`coalesce(sum(${t.turnoverContribution}) filter (where ${t.turnoverState} = 'reversal' and ${afterClear}), 0)`,
      staked: sql<string>`coalesce(sum(${t.amount}) filter (where ${isBet}), 0)`,
    })
    .from(t)
    .where(and(scope, eq(t.status, 'completed')));
  return sums ?? { counted: '0', deferred: '0', reversed: '0', staked: '0' };
}

export function roundScope({ walletId, currency, providerName, externalRoundId }: TurnoverRound) {
  const t = walletTransaction;
  return and(
    eq(t.walletId, walletId),
    eq(t.providerName, providerName),
    eq(t.externalRoundId, externalRoundId),
    eq(t.currency, currency),
  );
}
