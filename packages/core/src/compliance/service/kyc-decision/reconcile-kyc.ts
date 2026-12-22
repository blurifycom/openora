import { eq, desc } from 'drizzle-orm';
import type { KycVendorStatus, KycTier } from '@openora/core/contracts';
import { kycVerification } from '../../schema/index.js';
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
import { readVendorDateOfBirth } from './vendor-date-of-birth.js';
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
    const reconciled: KycReconcileOutcome[] = [];
    for (const row of targetRows) {
      reconciled.push(
        await reconcileKycRow(deps, trx, row, { ...opts, vendorStatus, dob, underageLanded }),
      );
    }

    const anyChanged = reconciled.some((outcome) => outcome.changed);
    const datedRepeat =
      dob.dateOfBirth !== undefined && reconciled.some((outcome) => outcome.repeatsApproval);
    const [primaryOutcome] = reconciled;
    const highRisk = anyChanged && opts.riskSignals && warrantsHighRiskTag(opts.riskSignals);
    if (
      !primaryOutcome ||
      !(anyChanged || datedRepeat) ||
      (dob.dateOfBirth === undefined && !highRisk)
    ) {
      return reconciled;
    }
    const signal = {
      userId: ownerUserId,
      playerId: await deps.identityReader.getPlayerIdByUserId(ownerUserId, trx),
      referenceId,
      tier: primaryOutcome.row.tier,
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
    if (opts.riskSignals && highRisk) {
      await deps.events.emitInTransaction(trx, 'compliance.kyc.high_risk_signal_detected', {
        ...signal,
        vpnOrTorDetected: opts.riskSignals.vpnOrTorDetected,
        dataCenterIpDetected: opts.riskSignals.dataCenterIpDetected,
        duplicateDeviceDetected: opts.riskSignals.duplicateDeviceDetected,
        highRiskCountryDetected: opts.riskSignals.highRiskCountryDetected,
      });
    }

    return reconciled;
  });

  if (outcomes.length === 0) {
    return null;
  }

  const primary = outcomes.find((outcome) => outcome.changed) ?? outcomes[0];
  return primary ? toKycDto(primary.row) : null;
}
