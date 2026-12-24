import { eq, and } from 'drizzle-orm';
import type { User, ClientMeta } from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import type {
  ReconciliationResolution,
  WalletReconciliationFinding,
} from '../../contract/index.js';
import {
  type WalletReconciliationFindingRow,
  walletReconciliationFinding,
  walletTransaction,
} from '../../schema/index.js';
import { announceDepositCompleted } from '../deposit/announce-deposit-completed.js';
import {
  DEPOSIT_FINDING_KINDS,
  lockVendorDeposit,
} from '../reconciliation-finding/insert-finding.js';
import { assertOutcomeAllowed } from './assert-outcome-allowed.js';
import { recordRgBreachForHandCredit } from './credit-deposit-finding.js';
import type { ReconciliationDeps } from './deps.js';
import { toFindingDto } from './list-findings.js';
import { ReconciliationFindingNotFoundError } from './reconciliation.errors.js';
import { recordFindingResolved } from './record-finding-resolved.js';
import { settleFinding } from './settle-finding.js';
import type { OpenFinding, Settlement } from './settlement.js';

export type ResolveFindingInput = {
  adminId: User['id'];
  id: WalletReconciliationFindingRow['id'];
  resolution: ReconciliationResolution;
  meta?: ClientMeta;
};

export async function resolveFinding(
  deps: ReconciliationDeps,
  input: ResolveFindingInput,
): Promise<WalletReconciliationFinding> {
  const { dto, credited } = await deps.drizzle.db.transaction((txn) =>
    resolveLockedFinding(deps, txn, input),
  );

  if (credited?.finding) {
    await recordRgBreachForHandCredit(deps, credited.finding, credited.deposit);
  }
  return dto;
}

async function resolveLockedFinding(
  deps: ReconciliationDeps,
  txn: DrizzleTx,
  { adminId, id, resolution, meta }: ResolveFindingInput,
) {
  await lockReportedDeposit(txn, id);
  const finding = await lockFinding(txn, id);
  if (finding.status !== 'open') {
    return { dto: toFindingDto(finding), credited: undefined };
  }
  assertOutcomeAllowed(finding.kind, resolution.outcome);
  const settlement = await settleFinding(deps, txn, { finding, adminId }, resolution);
  const row = await markResolved(txn, { finding, adminId }, settlement);
  await failSettledHeldRow(txn, settlement);
  await recordFindingResolved(deps, txn, {
    finding,
    adminId,
    row,
    resolution,
    settlement,
    meta,
  });
  const { creditedDeposit, releasedDeposit } = settlement;
  const announced = creditedDeposit ?? releasedDeposit;
  if (announced) {
    await announceDepositCompleted(deps.wallet, txn, announced);
  }
  return {
    dto: toFindingDto(row),
    credited: creditedDeposit
      ? { finding: row, deposit: creditedDeposit }
      : releasedDeposit
        ? { finding: undefined, deposit: releasedDeposit }
        : undefined,
  };
}

async function lockReportedDeposit(
  txn: DrizzleTx,
  id: WalletReconciliationFindingRow['id'],
): Promise<void> {
  const [reported] = await txn
    .select({
      kind: walletReconciliationFinding.kind,
      providerName: walletReconciliationFinding.providerName,
      externalId: walletReconciliationFinding.externalId,
    })
    .from(walletReconciliationFinding)
    .where(eq(walletReconciliationFinding.id, id));
  if (reported?.externalId && DEPOSIT_FINDING_KINDS.has(reported.kind)) {
    await lockVendorDeposit(txn, reported.providerName, reported.externalId);
  }
}

async function lockFinding(
  txn: DrizzleTx,
  id: WalletReconciliationFindingRow['id'],
): Promise<WalletReconciliationFindingRow> {
  const [finding] = await txn
    .select()
    .from(walletReconciliationFinding)
    .where(eq(walletReconciliationFinding.id, id))
    .for('update');
  if (!finding) {
    throw new ReconciliationFindingNotFoundError(id);
  }
  return finding;
}

async function markResolved(
  txn: DrizzleTx,
  { finding, adminId }: OpenFinding,
  { resolutionNote, transactionId }: Settlement,
): Promise<WalletReconciliationFindingRow> {
  const [row] = await txn
    .update(walletReconciliationFinding)
    .set({
      status: 'resolved',
      resolvedBy: adminId,
      resolvedAt: new Date(),
      resolutionNote,
      ...(transactionId ? { transactionId } : {}),
    })
    .where(eq(walletReconciliationFinding.id, finding.id))
    .returning();
  if (!row) {
    throw new ReconciliationFindingNotFoundError(finding.id);
  }
  return row;
}

async function failSettledHeldRow(txn: DrizzleTx, { settledHeldRow }: Settlement): Promise<void> {
  if (!settledHeldRow) {
    return;
  }
  await txn
    .update(walletTransaction)
    .set({ status: 'failed' })
    .where(
      and(
        eq(walletTransaction.id, settledHeldRow.id),
        eq(walletTransaction.type, settledHeldRow.type),
        eq(walletTransaction.status, 'processing'),
      ),
    );
}
