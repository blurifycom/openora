import { and, eq, gt } from 'drizzle-orm';
import type { DrizzleTx } from '@openora/core/server';
import { type SportsbookPlayerDebtRow, sportsbookPlayerDebt } from '../../schema/index.js';

export async function lockOutstandingDebts(
  tx: DrizzleTx,
  { userId, currency }: Pick<SportsbookPlayerDebtRow, 'userId' | 'currency'>,
): Promise<SportsbookPlayerDebtRow | undefined> {
  const [row] = await tx
    .select()
    .from(sportsbookPlayerDebt)
    .where(
      and(
        eq(sportsbookPlayerDebt.userId, userId),
        eq(sportsbookPlayerDebt.currency, currency),
        gt(sportsbookPlayerDebt.outstanding, '0'),
      ),
    )
    .for('update');
  return row;
}
