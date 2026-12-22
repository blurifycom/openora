import { type User, type KycTier, normalizeKycStatus } from '@openora/core/contracts';
import type { KycOverrideStatus } from '../../contract/index.js';
import { emitKycUpdated } from '../kyc-decision/emit-kyc-updated.js';
import { isDecided } from '../kyc-decision/is-decided.js';
import type { KycDeps } from '../kyc/deps.js';
import { toKycDto } from '../kyc/to-kyc-dto.js';
import {
  type UnderageHolds,
  withStaffDecisionLock,
  latestVerification,
} from '../shared/underage-holds.js';
import { applyManualDecision } from './apply-manual-decision.js';

export async function overrideKycStatus(
  deps: KycDeps,
  {
    userId,
    tier,
    status,
    reason,
    actorId,
  }: {
    userId: User['id'];
    tier: KycTier;
    status: KycOverrideStatus;
    reason: string;
    actorId: User['id'];
  },
) {
  return decideOverride(deps, { userId, tier, status, reason, actorId });
}

export async function decideOverride(
  deps: KycDeps,
  params: {
    userId: User['id'];
    tier: KycTier;
    status: KycOverrideStatus;
    reason: string;
    actorId: User['id'];
    heldBefore?: UnderageHolds;
  },
) {
  const { userId, tier, status, reason, actorId } = params;
  return withStaffDecisionLock(deps.drizzle.db, params, async (trx, current) => {
    const latest = await latestVerification(trx, userId, tier);
    const currentStatus = tier === 'basic' ? current.kycStatus : latest?.status;
    if (
      latest &&
      currentStatus &&
      normalizeKycStatus(currentStatus) === normalizeKycStatus(status)
    ) {
      return toKycDto(latest);
    }
    const applied = await applyManualDecision(deps, trx, {
      userId,
      tier,
      status,
      reason,
      actorId,
      referenceIdPrefix: 'manual-override',
      decidedAt: isDecided(status) ? new Date() : null,
    });
    await emitKycUpdated(deps, trx, {
      userId,
      playerId: current.id,
      tier,
      status,
      previousStatus: currentStatus ?? null,
      playerTransition: applied.playerTransition,
      actorId,
      reason,
      source: 'manual',
    });
    return applied.row;
  });
}
