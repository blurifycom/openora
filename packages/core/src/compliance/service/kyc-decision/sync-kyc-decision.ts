import type { KycVendorStatus, KycTier } from '@openora/core/contracts';
import type { KycDeps } from '../kyc/deps.js';
import { KycReferenceTierMismatchError } from '../kyc/kyc.errors.js';
import { underageHoldsOfReference } from '../shared/underage-holds.js';
import { reconcileKyc } from './reconcile-kyc.js';

export async function syncKycDecision(
  deps: KycDeps,
  {
    referenceId,
    status,
    receivedAt,
    webhookTier,
  }: { referenceId: string; status: KycVendorStatus; receivedAt?: Date; webhookTier?: KycTier },
) {
  const heldBefore = await underageHoldsOfReference(deps.drizzle.db, referenceId);
  const riskSignals = deps.kycAdapter.resolveRiskSignals
    ? await deps.kycAdapter.resolveRiskSignals(referenceId)
    : undefined;
  if (!deps.kycAdapter.resolveDecision) {
    return reconcileKyc(deps, referenceId, status, {
      tier: webhookTier,
      riskSignals,
      receivedAt,
      heldBefore,
    });
  }
  const decision = await deps.kycAdapter.resolveDecision(referenceId);
  if (webhookTier && decision.tier && webhookTier !== decision.tier) {
    throw new KycReferenceTierMismatchError(referenceId);
  }
  return reconcileKyc(deps, referenceId, decision.status, {
    tier: webhookTier ?? decision.tier,
    reason: decision.decisionReason,
    documentTypes: decision.documentTypes,
    checks: decision.checks,
    riskSignals,
    receivedAt,
    dateOfBirth: decision.dateOfBirth,
    heldBefore,
  });
}
