import { sql, eq } from 'drizzle-orm';
import type {
  KycDocument,
  KycRiskSignals,
  KycCheckResult,
  KycStatus,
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

const unchanged = (row: KycVerificationRow, repeatsApproval = false): KycReconcileOutcome => ({
  row,
  changed: false,
  repeatsApproval,
});

function isAlreadySettled(row: KycVerificationRow, status: KycStatus, isUnderage: boolean) {
  return (
    isHeldUnderage(row) ||
    (isSupersededKycSubmission(row) && !isUnderage) ||
    (row.status === status &&
      row.decidedAt !== null &&
      (!isUnderage || row.decisionReason === UNDERAGE_REASON))
  );
}

function isStaleDecision(row: KycVerificationRow, receivedAt: Date | undefined) {
  return !!receivedAt && !!row.decisionReceivedAt && receivedAt < row.decisionReceivedAt;
}

export async function reconcileKycRow(
  deps: KycDeps,
  trx: KycDb,
  row: KycVerificationRow,
  { dob, underageLanded, ...decision }: KycReconcileDecision,
): Promise<KycReconcileOutcome> {
  const checks = decision.checks ?? row.checks ?? undefined;
  const gated = gateVendorDecision(decision.vendorStatus, checks, dob);
  const { status } = gated;

  if (isAlreadySettled(row, status, dob.underage)) {
    return unchanged(row, row.status === 'approved' && status === 'approved');
  }
  if (isStaleDecision(row, decision.receivedAt) && !dob.underage) {
    kycLogger.warn(
      {
        referenceId: row.referenceId,
        incoming: decision.receivedAt,
        current: row.decisionReceivedAt,
      },
      'stale KYC decision refused: a newer decision is already applied for this reference',
    );
    return unchanged(row);
  }
  if (underageLanded && status === 'approved') {
    await auditDecisionNotApplied(trx, deps.audit, {
      ...row,
      status,
      source: 'webhook',
      reason: 'underage_decision_landed',
    });
    return unchanged(row);
  }

  const updated = await applyVendorDecision(deps, trx, row, {
    ...decision,
    checks,
    status,
    reason: gated.reason ?? decision.reason,
    isUnderage: dob.underage,
  });
  return { row: updated, changed: true, repeatsApproval: false };
}

async function applyVendorDecision(
  deps: KycDeps,
  trx: KycDb,
  row: KycVerificationRow,
  {
    status,
    reason,
    isUnderage,
    ...decision
  }: KycVendorDecisionDetails & { status: KycStatus; isUnderage: boolean },
): Promise<KycVerificationRow> {
  const previousStatus = isUnderage
    ? ((await latestVerification(trx, row.userId, row.tier))?.status ?? null)
    : row.status;
  const updated = findOneOrThrow(
    await trx
      .update(kycVerification)
      .set({
        status,
        decisionReason: reason ?? row.decisionReason,
        documentTypes: decision.documentTypes ?? row.documentTypes,
        riskSignals: decision.riskSignals ?? row.riskSignals,
        checks: decision.checks ?? null,
        decidedAt: isDecided(status) ? new Date() : row.decidedAt,
        decisionReceivedAt: decision.receivedAt ?? row.decisionReceivedAt,
        ...(isUnderage ? { createdAt: sql`clock_timestamp()` } : {}),
      })
      .where(eq(kycVerification.id, row.id))
      .returning(),
    new KycVerificationNotFoundError(row.id),
  );
  const playerTransition = await applyStandingStatus(deps, trx, updated, {
    actorId: null,
    source: 'webhook',
    reason,
  });
  await emitKycUpdated(deps, trx, {
    userId: row.userId,
    tier: row.tier,
    status,
    previousStatus,
    playerTransition,
    actorId: null,
    reason: reason ?? null,
    source: 'webhook',
  });
  return updated;
}
