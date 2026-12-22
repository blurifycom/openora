import { count, and, eq, gte, inArray, notInArray } from 'drizzle-orm';
import { type WalletTransactionStatus, HOUR_MS } from '@openora/core/contracts';
import type { DrizzleDb, DrizzleTx } from '@openora/core/server';
import type { WalletAutoWithdrawalConfig } from '../../contract/index.js';
import { walletTransaction } from '../../schema/index.js';

export const LARGE_WITHDRAWAL_THRESHOLD = '5000';

export const VELOCITY_IGNORED_STATUSES = [
  'failed',
  'cancelled',
] as const satisfies readonly WalletTransactionStatus[];

export async function frequentWithdrawalWalletIds(
  db: DrizzleDb | DrizzleTx,
  walletIds: string[],
  config: WalletAutoWithdrawalConfig | null,
): Promise<Set<string>> {
  const frequent = new Set<string>();
  const minCount = config?.velocityCount;
  if (walletIds.length === 0 || !minCount) {
    return frequent;
  }
  const since = new Date(Date.now() - config.velocityWindowHours * HOUR_MS);
  const counts = await db
    .select({ walletId: walletTransaction.walletId, n: count() })
    .from(walletTransaction)
    .where(
      and(
        eq(walletTransaction.type, 'withdrawal'),
        gte(walletTransaction.createdAt, since),
        inArray(walletTransaction.walletId, walletIds),
        notInArray(walletTransaction.status, [...VELOCITY_IGNORED_STATUSES]),
      ),
    )
    .groupBy(walletTransaction.walletId);
  for (const row of counts) {
    if (Number(row.n) >= minCount) {
      frequent.add(row.walletId);
    }
  }
  return frequent;
}
