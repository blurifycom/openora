import { and, eq, sql } from 'drizzle-orm';
import type { MoneyFunnelActivity, Uuid } from '@openora/core/contracts';
import type { DrizzleService } from '@openora/core/server';
import { wallet, walletTransaction } from '../../schema/index.js';
import { COMPLETED_STATUS } from './ggr-total.js';

export async function funnelActivity(
  drizzle: DrizzleService,
  userIds: readonly Uuid[],
): Promise<MoneyFunnelActivity> {
  if (userIds.length === 0) {
    return { deposited: [], placedBet: [] };
  }
  const usersWith = async (type: 'deposit' | 'bet') => {
    const rows = await drizzle.db
      .selectDistinct({ userId: wallet.userId })
      .from(walletTransaction)
      .innerJoin(wallet, eq(wallet.id, walletTransaction.walletId))
      .where(
        and(
          eq(walletTransaction.type, type),
          eq(walletTransaction.status, COMPLETED_STATUS),
          sql`${wallet.userId} = ANY(${sql.param([...userIds])}::uuid[])`,
        ),
      );
    return rows.map((row) => row.userId);
  };
  const [deposited, placedBet] = await Promise.all([usersWith('deposit'), usersWith('bet')]);
  return { deposited, placedBet };
}
