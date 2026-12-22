import { eq, desc } from 'drizzle-orm';
import type { KycRiskSignals, KycVendorStatus, KycTier } from '@openora/core/contracts';
import { foldAsync } from '@openora/core/server';
import { kycVerification } from '../../schema/index.js';
import type { KycDb } from '../kyc-submission/kyc-submission.types.js';
import { withKycReferenceLock } from '../kyc-submission/with-kyc-submit-lock.js';
import type { KycDeps } from '../kyc/deps.js';
import { KycReferenceOwnerMismatchError } from '../kyc/kyc.errors.js';
import { toKycDto } from '../kyc/to-kyc-dto.js';
import {
  type UnderageHolds,
  underageHoldsOfReference,
  lockPlayerRow,
  underageLandedSince,
} from '../shared/underage-holds.js';
import { applyVendorDateOfBirth } from './apply-vendor-date-of-birth.js';
import {
  type KycVendorDecisionDetails,
  type KycReconcileOutcome,
  reconcileKycRow,
} from './reconcile-kyc-row.js';
import { readVendorDateOfBirth, type VendorDateOfBirth } from './vendor-date-of-birth.js';
import { warrantsHighRiskTag } from './warrants-high-risk-tag.js';

export async function reconcileKyc(
  deps: KycDeps,
  referenceId: string,
  vendorStatus: KycVendorStatus,
  opts: KycVendorDecisionDetails & {
    tier?: KycTier;
    dateOfBirth?: string;
    heldBefore?: UnderageHolds;
  } = {},
) {
  const heldBefore =
    opts.heldBefore ?? (await underageHoldsOfReference(deps.drizzle.db, referenceId));
  const dob = readVendorDateOfBirth(deps, referenceId, opts.dateOfBirth);
  const outcomes = await withKycReferenceLock(deps.drizzle.db, referenceId, async (trx) => {
    const rows = await trx
      .select()
      .from(kycVerification)
      .where(eq(kycVerification.referenceId, referenceId))
      .orderBy(desc(kycVerification.createdAt))
      .for('update');
    const [firstRow] = rows;
    if (!firstRow) {
      return [];
    }
    const ownerUserId = firstRow.userId;
    if (rows.some((row) => row.userId !== ownerUserId)) {
      throw new KycReferenceOwnerMismatchError(referenceId);
    }
    await lockPlayerRow(trx, ownerUserId);
    const underageLanded = await underageLandedSince(trx, ownerUserId, heldBefore);
    const targetRows = opts.tier ? rows.filter((row) => row.tier === opts.tier) : rows;
    const reconciled = await foldAsync(targetRows, {
      seed: [] as KycReconcileOutcome[],
      step: async (done, row) => [
        ...done,
        await reconcileKycRow(deps, trx, row, { ...opts, vendorStatus, dob, underageLanded }),
      ],
    });
    await applyVendorSignals(deps, trx, reconciled, { dob, riskSignals: opts.riskSignals });
    return reconciled;
  });

  const primary = outcomes.find((outcome) => outcome.changed) ?? outcomes[0];
  return primary ? toKycDto(primary.row) : null;
}

async function applyVendorSignals(
  deps: KycDeps,
  trx: KycDb,
  reconciled: KycReconcileOutcome[],
  { dob, riskSignals }: { dob: VendorDateOfBirth; riskSignals: KycRiskSignals | undefined },
): Promise<void> {
  const [primary] = reconciled;
  const anyChanged = reconciled.some((outcome) => outcome.changed);
  const datedRepeat =
    dob.dateOfBirth !== undefined && reconciled.some((outcome) => outcome.repeatsApproval);
  const highRiskSignals =
    anyChanged && riskSignals && warrantsHighRiskTag(riskSignals) ? riskSignals : null;
  if (
    !primary ||
    !(anyChanged || datedRepeat) ||
    (dob.dateOfBirth === undefined && !highRiskSignals)
  ) {
    return;
  }
  const { userId, referenceId, tier } = primary.row;
  const signal = {
    userId,
    playerId: await deps.identityReader.getPlayerIdByUserId(userId, trx),
    referenceId,
    tier,
  };
  await applyVendorDateOfBirth(deps, trx, {
    dob,
    signal,
    approvals: reconciled
      .filter(({ row, changed, repeatsApproval }) =>
        changed ? row.status === 'approved' : repeatsApproval,
      )
      .map((outcome) => outcome.row),
  });
  if (highRiskSignals) {
    await deps.events.emitInTransaction(trx, 'compliance.kyc.high_risk_signal_detected', {
      ...signal,
      vpnOrTorDetected: highRiskSignals.vpnOrTorDetected,
      dataCenterIpDetected: highRiskSignals.dataCenterIpDetected,
      duplicateDeviceDetected: highRiskSignals.duplicateDeviceDetected,
      highRiskCountryDetected: highRiskSignals.highRiskCountryDetected,
    });
  }
}
