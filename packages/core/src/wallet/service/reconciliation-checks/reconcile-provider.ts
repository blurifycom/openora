import { and, eq, gte } from 'drizzle-orm';
import type { PaymentWebhookEvent } from '@openora/core/contracts';
import { type WalletJobRun, walletCustodySweep } from '../../schema/index.js';
import {
  depositStatusIsNoOp,
  recordDepositStatus,
} from '../deposit-address/record-deposit-status.js';
import type { CycleTally } from '../reconciliation/cycle-tally.js';
import type { ReconciliationDeps } from '../reconciliation/deps.js';
import { reconcileWithdrawalStatus } from '../withdrawal-approval/reconcile-withdrawal-status.js';
import {
  batchLookupByProviderRefId,
  batchDepositStatusesSeen,
} from './batch-lookup-by-provider-ref-id.js';
import { keepRecordable, reconcileDeposits } from './reconcile-deposits.js';

export async function reconcileProvider(
  deps: ReconciliationDeps,
  {
    runId,
    providerName,
    since,
    until,
    tally,
  }: {
    runId: WalletJobRun['runId'];
    providerName: string;
    since: Date;
    until: Date;
    tally: CycleTally;
  },
): Promise<void> {
  const provider = deps.paymentProviders.get(providerName);
  if (!provider?.adapter.listTransactions) {
    return;
  }
  const events = await provider.adapter.listTransactions({ since, until });

  const swept = await sweptExternalIds(deps, providerName, since);
  const relevant = events.filter((event) => !swept.has(event.externalId));

  const deposits = relevant.filter(
    (event): event is Extract<PaymentWebhookEvent, { kind: 'deposit' }> => event.kind === 'deposit',
  );
  const statuses = keepRecordable(
    relevant.filter(
      (event): event is Extract<PaymentWebhookEvent, { kind: 'deposit_status' }> =>
        event.kind === 'deposit_status',
    ),
    providerName,
  );
  const withdrawals = relevant.filter(
    (event): event is Extract<PaymentWebhookEvent, { kind: 'withdrawal' }> =>
      event.kind === 'withdrawal',
  );

  const externalIds = [...deposits, ...statuses].map((event) => event.externalId);
  const ledger = await batchLookupByProviderRefId(deps, providerName, externalIds);
  const seen = await batchDepositStatusesSeen(deps, providerName, externalIds);

  for (const event of statuses) {
    const statusesSeen = seen.get(event.externalId) ?? new Set();
    const recorded = ledger.get(event.externalId);
    if (
      (recorded && recorded.status !== 'pending') ||
      depositStatusIsNoOp(statusesSeen, event.status)
    ) {
      continue;
    }
    await recordDepositStatus(deps.wallet, event, providerName);
  }

  await reconcileDeposits(deps, { runId, providerName, deposits, ledger, seen, tally });

  for (const event of withdrawals) {
    await reconcileWithdrawalStatus(deps.wallet, event, providerName);
    tally.add({ withdrawalsReconciled: 1 });
  }
}

async function sweptExternalIds(
  deps: ReconciliationDeps,
  providerName: string,
  since: Date,
): Promise<Set<string>> {
  const rows = await deps.drizzle.db
    .select({ externalId: walletCustodySweep.externalId })
    .from(walletCustodySweep)
    .where(
      and(
        eq(walletCustodySweep.providerName, providerName),
        gte(walletCustodySweep.createdAt, since),
      ),
    );
  return new Set(rows.map((row) => row.externalId).filter((id): id is string => id !== null));
}
