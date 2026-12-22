import { sql, eq } from 'drizzle-orm';
import type {
  KycDocument,
  KycRiskSignals,
  KycCheckResult,
  KycVendorStatus,
} from '@openora/core/contracts';
import { findOneOrThrow } from '@openora/core/server';
import { type KycVerificationRow, kycVerification } from '../../schema/index.js';
import { type KycDb } from '../kyc-submission/kyc-submission.types.js';
import {
  isHeldUnderage,
  isSupersededKycSubmission,
  UNDERAGE_REASON,
} from '../kyc-submission/is-standing-kyc-verification.js';
import { type KycDeps, kycLogger } from '../kyc/deps.js';
import { KycVerificationNotFoundError } from '../kyc/kyc.errors.js';
import { auditDecisionNotApplied, latestVerification } from '../shared/underage-holds.js';
import { applyStandingStatus } from './apply-standing-status.js';
import { emitKycUpdated } from './emit-kyc-updated.js';
import { gateVendorDecision } from './gate-vendor-decision.js';
import { isDecided } from './is-decided.js';
import type { VendorDateOfBirth } from './vendor-date-of-birth.js';

export type KycVendorDecisionDetails = {
  reason?: string;
  documentTypes?: KycDocument['type'][];
  riskSignals?: KycRiskSignals;
  checks?: KycCheckResult[];
  receivedAt?: Date;
};

type KycReconcileDecision = KycVendorDecisionDetails & {
  vendorStatus: KycVendorStatus;
  dob: VendorDateOfBirth;
  underageLanded: boolean;
};

export type KycReconcileOutcome = {
  row: KycVerificationRow;
  changed: boolean;
  repeatsApproval: boolean;
};

export async function reconcileKycRow(
  deps: KycDeps,
  trx: KycDb,
  row: KycVerificationRow,
  { dob, underageLanded, ...decision }: KycReconcileDecision,
): Promise<KycReconcileOutcome> {
  const persistedChecks = decision.checks ?? row.checks ?? undefined;
  const { status, reason } = gateVendorDecision(decision.vendorStatus, persistedChecks, dob);
  const reasonFromThisReconcile = reason ?? decision.reason;
  const decisionReason = reasonFromThisReconcile ?? row.decisionReason;

  if (
    isHeldUnderage(row) ||
    (isSupersededKycSubmission(row) && !dob.underage) ||
    (row.status === status &&
      row.decidedAt &&
      (!dob.underage || row.decisionReason === UNDERAGE_REASON))
  ) {
    const repeatsApproval = row.status === 'approved' && status === 'approved';
    return { row, changed: false, repeatsApproval };
  }

  const isStale =
    !!decision.receivedAt &&
    !!row.decisionReceivedAt &&
    decision.receivedAt < row.decisionReceivedAt;
  if (isStale && !dob.underage) {
    kycLogger.warn(
      {
        referenceId: row.referenceId,
        incoming: decision.receivedAt,
        current: row.decisionReceivedAt,
      },
      'stale KYC decision refused: a newer decision is already applied for this reference',
    );
    return { row, changed: false, repeatsApproval: false };
  }

  if (underageLanded && status === 'approved') {
    await auditDecisionNotApplied(trx, deps.audit, {
      ...row,
      status,
      source: 'webhook',
      reason: 'underage_decision_landed',
    });
    return { row, changed: false, repeatsApproval: false };
  }

  const previousStatus = dob.underage
    ? ((await latestVerification(trx, row.userId, row.tier))?.status ?? null)
    : row.status;
  const updated = findOneOrThrow(
    await trx
      .update(kycVerification)
      .set({
        status,
        decisionReason,
        documentTypes: decision.documentTypes ?? row.documentTypes,
        riskSignals: decision.riskSignals ?? row.riskSignals,
        checks: persistedChecks ?? null,
        decidedAt: isDecided(status) ? new Date() : row.decidedAt,
        decisionReceivedAt: decision.receivedAt ?? row.decisionReceivedAt,
        ...(dob.underage ? { createdAt: sql`clock_timestamp()` } : {}),
      })
      .where(eq(kycVerification.id, row.id))
      .returning(),
    new KycVerificationNotFoundError(row.id),
  );
  const playerTransition = await applyStandingStatus(deps, trx, updated, {
    actorId: null,
    source: 'webhook',
    reason: reasonFromThisReconcile,
  });
  await emitKycUpdated(deps, trx, {
    userId: row.userId,
    tier: row.tier,
    status,
    previousStatus,
    playerTransition,
    actorId: null,
    reason: reasonFromThisReconcile ?? null,
    source: 'webhook',
  });
  return { row: updated, changed: true, repeatsApproval: false };
}
