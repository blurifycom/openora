import { and, inArray, isNotNull, sql, eq } from 'drizzle-orm';
import { mapConcurrent } from '@openora/core/server';
import { walletCustodySweep } from '../../schema/index.js';
import { type CustodySweepDeps, IN_FLIGHT_STATUSES } from './deps.js';

export async function resolveInFlightSweeps(
  deps: CustodySweepDeps,
  concurrency: number,
  batchSize: number,
): Promise<void> {
  const rows = await deps.drizzle.db
    .select()
    .from(walletCustodySweep)
    .where(
      and(
        inArray(walletCustodySweep.status, IN_FLIGHT_STATUSES),
        isNotNull(walletCustodySweep.externalId),
      ),
    )
    .orderBy(sql`random()`)
    .limit(batchSize);
  await mapConcurrent(rows, concurrency, async (row) => {
    const adapter = deps.paymentProviders.get(row.providerName)?.adapter;
    if (!adapter?.getWithdrawalStatus || !row.externalId) {
      return;
    }
    const result = await adapter.getWithdrawalStatus(row.externalId);
    if (!result || result.status === 'processing') {
      return;
    }
    await deps.drizzle.db
      .update(walletCustodySweep)
      .set({ status: result.status, txHash: result.txHash ?? row.txHash })
      .where(eq(walletCustodySweep.id, row.id));
  });
}
