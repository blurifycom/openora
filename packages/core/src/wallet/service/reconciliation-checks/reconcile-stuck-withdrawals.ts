import { sql, and, eq, lt, asc, isNull, inArray } from 'drizzle-orm';
import { MINUTE_MS, DEFAULT_PAYMENT_PROVIDER } from '@openora/core/contracts';
import {
  walletReconciliationFinding,
  type WalletJobRun,
  walletTransaction,
  type WalletTransaction,
} from '../../schema/index.js';
import type { ReconciliationFindingInput } from '../reconciliation-finding/finding-values.js';
import { recordReconciliationFinding } from '../reconciliation-finding/record-reconciliation-finding.js';
import type { CycleTally } from '../reconciliation/cycle-tally.js';
import { type ReconciliationDeps, reconciliationLogger } from '../reconciliation/deps.js';
import { reconcileWithdrawalStatus } from '../withdrawal-approval/reconcile-withdrawal-status.js';
import { requeueNeverDispatched } from '../withdrawal-approval/restore-queued.js';

const STUCK_WITHDRAWAL_REQUESTED_AFTER_MINUTES = 24 * 60;

const stillReported = sql`(${walletReconciliationFinding.status} = 'open'
  OR ${walletReconciliationFinding.resolvedBy} IS NOT NULL)`;

export async function reconcileStuckWithdrawals(
  deps: ReconciliationDeps,
  {
    runId,
    stuckAfterMinutes,
    batchSize,
    tally,
  }: {
    runId: WalletJobRun['runId'];
    stuckAfterMinutes: number;
    batchSize: number;
    tally: CycleTally;
  },
): Promise<void> {
  const cutoff = new Date(Date.now() - stuckAfterMinutes * MINUTE_MS);
  const alreadyReported = sql<boolean>`EXISTS (
      SELECT 1 FROM ${walletReconciliationFinding}
      WHERE ${walletReconciliationFinding.kind} IN
            ('unknown_at_provider', 'stuck_withdrawal_approved', 'stuck_withdrawal_processing')
        AND (${walletReconciliationFinding.kind} = 'stuck_withdrawal_approved')
            = (${walletTransaction.providerName} IS NULL)
        AND ${walletReconciliationFinding.providerName}
            = coalesce(${walletTransaction.providerName}, ${DEFAULT_PAYMENT_PROVIDER})
        AND ${walletReconciliationFinding.externalId}
            = coalesce(${walletTransaction.providerRefId}, ${walletTransaction.id}::text)
        AND ${stillReported}
    )`;
  const stuck = await deps.drizzle.db
    .select()
    .from(walletTransaction)
    .where(
      and(
        eq(walletTransaction.status, 'processing'),
        eq(walletTransaction.type, 'withdrawal'),
        lt(sql`coalesce(${walletTransaction.reviewedAt}, ${walletTransaction.createdAt})`, cutoff),
      ),
    )
    .orderBy(asc(alreadyReported), asc(walletTransaction.createdAt))
    .limit(batchSize);

  for (const tx of stuck) {
    try {
      if (tx.providerName) {
        await reconcileStuckWithdrawal(deps, { runId, tx, tally });
      } else {
        await reportStuckWithdrawal(deps, { runId, tx, why: 'no provider recorded', tally });
        await requeueNeverDispatched(deps.wallet, tx.id, cutoff);
      }
    } catch (err) {
      reconciliationLogger.error(
        { err, transactionId: tx.id },
        'reconciliation: stuck withdrawal check failed',
      );
      await reportStuckWithdrawal(deps, { runId, tx, why: 'status check failed', tally });
    }
  }
}

async function reportStuckWithdrawal(
  deps: ReconciliationDeps,
  {
    runId,
    tx,
    why,
    tally,
  }: {
    runId: WalletJobRun['runId'];
    tx: WalletTransaction;
    why: string;
    tally: CycleTally;
  },
): Promise<void> {
  try {
    const filed = await recordReconciliationFinding(
      deps.drizzle.db,
      {
        runId,
        providerName: tx.providerName ?? DEFAULT_PAYMENT_PROVIDER,
        kind: tx.providerName ? 'stuck_withdrawal_processing' : 'stuck_withdrawal_approved',
        currency: tx.currency,
        network: tx.network,
        amount: tx.amount,
        transactionId: tx.id,
        externalId: tx.providerRefId ?? tx.id,
        detail: `withdrawal processing since ${(tx.reviewedAt ?? tx.createdAt).toISOString()}; ${why}`,
      },
      deps.audit,
    );
    if (filed) {
      tally.add({ stuckWithdrawals: 1 });
    }
  } catch (err) {
    reconciliationLogger.error(
      { err, transactionId: tx.id },
      'reconciliation: stuck withdrawal not filed',
    );
  }
}

type StuckWithdrawal = {
  runId: WalletJobRun['runId'];
  tx: WalletTransaction;
  tally: CycleTally;
};

async function reconcileStuckWithdrawal(
  deps: ReconciliationDeps,
  { runId, tx, tally }: StuckWithdrawal,
): Promise<void> {
  const providerName = tx.providerName ?? DEFAULT_PAYMENT_PROVIDER;

  if (!tx.providerRefId) {
    await recoverUnreferencedWithdrawal(deps, { runId, tx, tally }, providerName);
    return;
  }

  const provider = deps.paymentProviders.get(providerName);
  const status = await provider?.adapter.getWithdrawalStatus?.(tx.providerRefId);
  if (status) {
    await reconcileWithdrawalStatus(
      deps.wallet,
      {
        kind: 'withdrawal',
        externalId: tx.providerRefId,
        status: status.status,
        ...(status.txHash ? { txHash: status.txHash } : {}),
      },
      providerName,
    );
    return;
  }

  await fileUnknownAtProvider(
    deps,
    { runId, tx, tally },
    {
      providerName,
      externalId: tx.providerRefId,
      detail: 'vendor has no record of this withdrawal',
    },
  );
}

async function recoverUnreferencedWithdrawal(
  deps: ReconciliationDeps,
  stuck: StuckWithdrawal,
  providerName: string,
): Promise<void> {
  const { tx } = stuck;
  const provider = deps.paymentProviders.get(providerName);
  const found = await provider?.adapter.findWithdrawalByReference?.(tx.id);
  if (!found) {
    await fileUnknownAtProvider(deps, stuck, {
      providerName,
      externalId: tx.id,
      detail: 'withdrawal has no providerRefId to look up at the vendor',
    });
    return;
  }
  const recovered = await deps.drizzle.db
    .update(walletTransaction)
    .set({ providerName, providerRefId: found.externalId })
    .where(
      and(
        eq(walletTransaction.id, tx.id),
        eq(walletTransaction.status, 'processing'),
        isNull(walletTransaction.providerRefId),
      ),
    )
    .returning({ id: walletTransaction.id });
  if (recovered.length === 0) {
    return;
  }
  await reconcileWithdrawalStatus(
    deps.wallet,
    {
      kind: 'withdrawal',
      externalId: found.externalId,
      status: found.status,
      ...(found.txHash ? { txHash: found.txHash } : {}),
    },
    providerName,
  );
}

type UnknownWithdrawal = {
  providerName: string;
  externalId: NonNullable<ReconciliationFindingInput['externalId']>;
  detail: string;
};

async function fileUnknownAtProvider(
  deps: ReconciliationDeps,
  { runId, tx, tally }: StuckWithdrawal,
  { providerName, externalId, detail }: UnknownWithdrawal,
): Promise<void> {
  tally.add({ unknownAtProvider: 1 });
  await recordReconciliationFinding(
    deps.drizzle.db,
    {
      runId,
      providerName,
      kind: 'unknown_at_provider',
      currency: tx.currency,
      network: tx.network,
      amount: tx.amount,
      transactionId: tx.id,
      externalId,
      detail,
    },
    deps.audit,
  );
}

export async function reportStuckRequestedWithdrawals(
  deps: ReconciliationDeps,
  {
    runId,
    batchSize,
    tally,
  }: { runId: WalletJobRun['runId']; batchSize: number; tally: CycleTally },
): Promise<void> {
  const cutoff = new Date(Date.now() - STUCK_WITHDRAWAL_REQUESTED_AFTER_MINUTES * MINUTE_MS);
  const alreadyReported = sql<boolean>`EXISTS (
      SELECT 1 FROM ${walletReconciliationFinding}
      WHERE ${walletReconciliationFinding.kind} = 'stuck_withdrawal_requested'
        AND ${walletReconciliationFinding.externalId} = ${walletTransaction.id}::text
        AND ${stillReported}
    )`;
  const stuck = await deps.drizzle.db
    .select()
    .from(walletTransaction)
    .where(
      and(
        eq(walletTransaction.type, 'withdrawal'),
        inArray(walletTransaction.status, ['pending', 'on_hold']),
        lt(walletTransaction.createdAt, cutoff),
      ),
    )
    .orderBy(asc(alreadyReported), asc(walletTransaction.createdAt))
    .limit(batchSize);
  for (const tx of stuck) {
    try {
      const filed = await recordReconciliationFinding(
        deps.drizzle.db,
        {
          runId,
          providerName: DEFAULT_PAYMENT_PROVIDER,
          kind: 'stuck_withdrawal_requested',
          currency: tx.currency,
          network: tx.network,
          amount: tx.amount,
          transactionId: tx.id,
          externalId: tx.id,
          detail: `withdrawal requested ${tx.createdAt.toISOString()} and still undecided`,
        },
        deps.audit,
      );
      if (filed) {
        tally.add({ stuckWithdrawals: 1 });
      }
    } catch (err) {
      reconciliationLogger.error(
        { err, transactionId: tx.id },
        'reconciliation: stuck requested withdrawal not filed',
      );
    }
  }
}
