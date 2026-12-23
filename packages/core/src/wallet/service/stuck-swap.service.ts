import { MINUTE_MS, type AuditWritePort } from '@openora/core/contracts';
import type { DrizzleDb } from '@openora/core/server';
import { and, asc, eq, lt, sql } from 'drizzle-orm';
import {
  walletReconciliationFinding,
  walletTransaction,
  type WalletJobRun,
  type WalletTransaction,
} from '../schema/index.js';
import { SWAP_DESK_PROVIDER_LABEL } from './ledger-invariant.service.js';
import { recordReconciliationFinding } from './reconciliation-finding.service.js';

export type RecoverSwap = (out: WalletTransaction) => Promise<WalletTransaction['status']>;

type StuckSwapCycle = {
  db: DrizzleDb;
  audit: AuditWritePort;
  runId: WalletJobRun['runId'];
  stuckAfterMinutes: number;
  batchSize: number;
  recoverSwap?: RecoverSwap;
  onRecoveryFailed: (context: Record<string, unknown>) => void;
};

function findStuckSwaps({ db, stuckAfterMinutes, batchSize }: StuckSwapCycle) {
  const cutoff = new Date(Date.now() - stuckAfterMinutes * MINUTE_MS);
  const alreadyReported = sql<boolean>`EXISTS (
      SELECT 1 FROM ${walletReconciliationFinding}
      WHERE ${walletReconciliationFinding.kind} = 'stuck_swap'
        AND ${walletReconciliationFinding.providerName}
            = coalesce(${walletTransaction.providerName}, ${SWAP_DESK_PROVIDER_LABEL})
        AND ${walletReconciliationFinding.externalId}
            = coalesce(${walletTransaction.providerRefId}, ${walletTransaction.id}::text)
    )`;
  return db
    .select()
    .from(walletTransaction)
    .where(
      and(
        eq(walletTransaction.status, 'processing'),
        eq(walletTransaction.type, 'swap_out'),
        lt(walletTransaction.createdAt, cutoff),
      ),
    )
    .orderBy(asc(alreadyReported), asc(walletTransaction.createdAt))
    .limit(batchSize);
}

async function isRecovered(
  tx: WalletTransaction,
  { runId, recoverSwap, onRecoveryFailed }: StuckSwapCycle,
): Promise<boolean> {
  try {
    const status = await recoverSwap?.(tx);
    return status !== undefined && status !== 'processing';
  } catch (err) {
    onRecoveryFailed({ err, runId, transactionId: tx.id });
    return false;
  }
}

export async function finishOrReportStuckSwaps(
  cycle: StuckSwapCycle,
): Promise<{ recovered: number; reported: number }> {
  const { db, audit, runId } = cycle;
  const outcome = { recovered: 0, reported: 0 };
  for (const tx of await findStuckSwaps(cycle)) {
    if (await isRecovered(tx, cycle)) {
      outcome.recovered += 1;
      continue;
    }
    outcome.reported += 1;
    await recordReconciliationFinding(
      db,
      {
        runId,
        providerName: tx.providerName ?? SWAP_DESK_PROVIDER_LABEL,
        kind: 'stuck_swap',
        currency: tx.currency,
        amount: tx.amount,
        transactionId: tx.id,
        externalId: tx.providerRefId ?? tx.id,
        detail: `swap_out ${tx.id} has been processing since ${tx.createdAt.toISOString()}`,
      },
      audit,
    );
  }
  return outcome;
}
