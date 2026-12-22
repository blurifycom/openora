import { sql, count, and, eq, gte } from 'drizzle-orm';
import { DAY_MS, type PlatformConfig } from '@openora/core/contracts';
import { type DrizzleTx, MONEY_ZERO, moneyCompare, moneyAdd } from '@openora/core/server';
import { type Wallet, walletTransaction } from '../../schema/index.js';

const DAILY_CAP_WINDOW_MS = DAY_MS;

export const AUTO_APPROVED_REASON = 'auto-approved';

export async function autoApprovalCaps(
  {
    walletId,
    pivotAmount,
    cfg,
  }: {
    walletId: Wallet['id'];
    pivotAmount: string;
    cfg: NonNullable<PlatformConfig['autoWithdrawal']>;
  },
  db: DrizzleTx,
): Promise<{ exceeded: boolean; amountUsed: string | null; countUsed: number }> {
  const since = new Date(Date.now() - DAILY_CAP_WINDOW_MS);
  const [row] = await db
    .select({
      total: sql<string>`coalesce(sum(${walletTransaction.autoApprovalPivotAmount}), 0)`,
      n: count(),
      priced: count(walletTransaction.autoApprovalPivotAmount),
    })
    .from(walletTransaction)
    .where(
      and(
        eq(walletTransaction.walletId, walletId),
        eq(walletTransaction.type, 'withdrawal'),
        eq(walletTransaction.reviewReason, AUTO_APPROVED_REASON),
        gte(walletTransaction.createdAt, since),
      ),
    );
  const countUsed = row?.n ?? 0;
  const amountUsed = (row?.priced ?? 0) < countUsed ? null : (row?.total ?? MONEY_ZERO);
  const amountExceeded =
    cfg.dailyCapAmount !== undefined &&
    (amountUsed === null ||
      moneyCompare(moneyAdd(amountUsed, pivotAmount), cfg.dailyCapAmount) > 0);
  const countExceeded = cfg.dailyCapCount !== undefined && countUsed + 1 > cfg.dailyCapCount;
  return { exceeded: amountExceeded || countExceeded, amountUsed, countUsed };
}
