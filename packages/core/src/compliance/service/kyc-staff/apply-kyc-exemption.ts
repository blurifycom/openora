import type { User } from '@openora/core/contracts';
import { findOneOrThrow } from '@openora/core/server';
import { kycVerification } from '../../schema/index.js';
import { applyStandingStatus } from '../kyc-decision/apply-standing-status.js';
import { emitKycUpdated } from '../kyc-decision/emit-kyc-updated.js';
import { withKycSubmitLock } from '../kyc-submission/with-kyc-submit-lock.js';
import { refuseLiveKycSubmission } from '../kyc-submission/has-live-kyc-submission.js';
import type { KycDeps } from '../kyc/deps.js';
import { KycVerificationNotFoundError } from '../kyc/kyc.errors.js';
import {
  underageHolds,
  requirePlayerRowForUpdate,
  underageLandedSince,
  auditDecisionNotApplied,
  latestVerification,
} from '../shared/underage-holds.js';

export async function applyKycExemption(
  deps: KycDeps,
  userId: User['id'],
  params: { countryCode: string | null; reason: 'global_disabled' | 'country_exempt' },
): Promise<void> {
  const heldBefore = await underageHolds(deps.drizzle.db, [userId]);
  await withKycSubmitLock(deps.drizzle.db, userId, 'basic', async (trx) => {
    const current = await requirePlayerRowForUpdate(trx, userId);
    if (await underageLandedSince(trx, userId, heldBefore)) {
      await auditDecisionNotApplied(trx, deps.audit, {
        userId,
        tier: 'basic',
        status: 'approved',
        source: 'exemption',
        reason: 'underage_decision_landed',
      });
      return;
    }
    const existing = await latestVerification(trx, userId, 'basic');
    if (existing) {
      return;
    }
    await refuseLiveKycSubmission(trx, userId, 'basic');

    const decisionReason =
      params.reason === 'global_disabled'
        ? 'KYC is globally disabled'
        : `Country ${params.countryCode ?? 'unknown'} is exempt from KYC`;
    const row = findOneOrThrow(
      await trx
        .insert(kycVerification)
        .values({
          userId,
          provider: 'exemption',
          referenceId: `exemption-${params.countryCode ?? 'global'}`,
          tier: 'basic',
          status: 'approved',
          documentTypes: [],
          triggeredBy: 'exemption',
          decisionReason,
          decidedAt: new Date(),
        })
        .returning(),
      new KycVerificationNotFoundError(userId),
    );
    const playerTransition = await applyStandingStatus(deps, trx, row, {
      actorId: null,
      source: 'exemption',
    });
    await deps.audit.recordInTransaction(trx, {
      actorType: 'system',
      action: 'compliance.kyc.updated',
      resourceType: 'player',
      resourceId: playerTransition?.playerId ?? current.id,
      before: { kycStatus: current.kycStatus, tier: 'basic' },
      after: {
        kycStatus: 'approved',
        tier: 'basic',
        reason: decisionReason,
        source: 'exemption',
      },
    });
    await emitKycUpdated(deps, trx, {
      userId,
      playerId: playerTransition?.playerId ?? current.id,
      tier: 'basic',
      status: 'approved',
      previousStatus: current.kycStatus,
      playerTransition,
      actorId: null,
      reason: decisionReason,
      source: 'exemption',
      auditRecorded: true,
    });
  });
}
