import { sql, and, eq, lt, asc, isNull, inArray } from 'drizzle-orm';
import { MINUTE_MS, DEFAULT_PAYMENT_PROVIDER } from '@openora/core/contracts';
import {
  walletReconciliationFinding,
  type WalletJobRun,
  walletTransaction,
  type WalletTransaction,
} from '../../schema/index.js';
import { recordReconciliationFinding } from '../reconciliation-finding/record-reconciliation-finding.js';
import { type ReconciliationDeps, reconciliationLogger } from '../reconciliation/deps.js';
import { reconcileWithdrawalStatus } from '../withdrawal-approval/reconcile-withdrawal-status.js';
import { requeueNeverDispatched } from '../withdrawal-approval/restore-queued.js';

const STUCK_WITHDRAWAL_REQUESTED_AFTER_MINUTES = 24 * 60;

const stillReported = sql`(${walletReconciliationFinding.status} = 'open'
  OR ${walletReconciliationFinding.resolvedBy} IS NOT NULL)`;

export async function reconcileStuckWithdrawals(
  deps: ReconciliationDeps,
  runId: WalletJobRun['runId'],
  stuckAfterMinutes: number,
  batchSize: number,
  counts: { unknownAtProvider: number; stuckWithdrawals: number },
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
        await reconcileStuckWithdrawal(deps, runId, tx, counts);
      } else {
        await reportStuckWithdrawal(deps, runId, tx, 'no provider recorded', counts);
        await requeueNeverDispatched(deps.wallet, tx.id, cutoff);
      }
    } catch (err) {
      reconciliationLogger.error(
        { err, transactionId: tx.id },
        'reconciliation: stuck withdrawal check failed',
      );
      await reportStuckWithdrawal(deps, runId, tx, 'status check failed', counts);
    }
  }
}

async function reportStuckWithdrawal(
  deps: ReconciliationDeps,
  runId: WalletJobRun['runId'],
  tx: WalletTransaction,
  why: string,
  counts: { stuckWithdrawals: number },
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
      counts.stuckWithdrawals += 1;
    }
  } catch (err) {
    reconciliationLogger.error(
      { err, transactionId: tx.id },
      'reconciliation: stuck withdrawal not filed',
    );
  }
}

async function reconcileStuckWithdrawal(
  deps: ReconciliationDeps,
  runId: WalletJobRun['runId'],
  tx: WalletTransaction,
  counts: { unknownAtProvider: number },
): Promise<void> {
  const providerName = tx.providerName ?? DEFAULT_PAYMENT_PROVIDER;
  const provider = deps.paymentProviders.get(providerName);

  if (!tx.providerRefId) {
    const found = await provider?.adapter.findWithdrawalByReference?.(tx.id);
    if (found) {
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
      return;
    }
    counts.unknownAtProvider += 1;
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
        externalId: tx.id,
        detail: 'withdrawal has no providerRefId to look up at the vendor',
      },
      deps.audit,
    );
    return;
  }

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

  counts.unknownAtProvider += 1;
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
      externalId: tx.providerRefId,
      detail: 'vendor has no record of this withdrawal',
    },
    deps.audit,
  );
}

export async function reportStuckRequestedWithdrawals(
  deps: ReconciliationDeps,
  runId: WalletJobRun['runId'],
  batchSize: number,
  counts: { stuckWithdrawals: number },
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
        counts.stuckWithdrawals += 1;
      }
    } catch (err) {
      reconciliationLogger.error(
        { err, transactionId: tx.id },
        'reconciliation: stuck requested withdrawal not filed',
      );
    }
  }
}
