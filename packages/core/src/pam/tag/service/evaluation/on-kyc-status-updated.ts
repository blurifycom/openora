import {
  type KycStatus,
  domainEventSchemas,
  type User,
  type KycTier,
  normalizeKycStatus,
} from '@openora/core/contracts';
import { moneyToNumber } from '@openora/core/server';
import type { TagEvaluationDeps } from './tag-evaluation-deps.js';
import { getEnabledRule, tryAssignTag, tryRemoveTag } from './try-assign-tag.js';

export function isPendingKycStatus(status: KycStatus): boolean {
  return status === 'pending' || status === 'resubmission_requested';
}

export async function onKycSubmitted(deps: TagEvaluationDeps, payload: unknown) {
  const parsed = domainEventSchemas['compliance.kyc.submitted'].safeParse(payload);
  if (!parsed.success) {
    return;
  }
  const { userId, tier } = parsed.data;
  await removeKycNeededTag(deps, userId, tier, 'kyc resubmitted');
  if (tier !== 'basic') {
    return;
  }
  const rule = await getEnabledRule(deps, 'kyc_pending');
  if (!rule) {
    return;
  }
  const status = await deps.identityReader.getPlayerKycStatusByUserId(userId);
  if (!status || !isPendingKycStatus(status)) {
    return;
  }
  await tryAssignTag(deps, {
    userId,
    tagKey: 'kyc_pending',
    reason: 'kyc verification initiated',
  });
}

async function removeKycNeededTag(
  deps: TagEvaluationDeps,
  userId: User['id'],
  tier: KycTier,
  reason: string,
) {
  const tagKey = tier === 'basic' ? 'basic_kyc_needed' : 'advanced_kyc_needed';
  const rule = await getEnabledRule(deps, tagKey);
  if (rule) {
    await tryRemoveTag(deps, { userId, tagKey, reason });
  }
}

async function evaluateBasicKycNeededOnRejection(deps: TagEvaluationDeps, userId: User['id']) {
  const rule = await getEnabledRule(deps, 'basic_kyc_needed');
  if (!rule) {
    return;
  }
  const lifetimeDeposit = await deps.walletReader.getLifetimeDeposit(userId);
  if (lifetimeDeposit === null || moneyToNumber(lifetimeDeposit) > 0) {
    await tryAssignTag(deps, {
      userId,
      tagKey: 'basic_kyc_needed',
      reason: 'kyc rejected with a completed deposit on file',
    });
  }
}

export async function onKycStatusUpdated(deps: TagEvaluationDeps, payload: unknown) {
  const parsed = domainEventSchemas['compliance.kyc.updated'].safeParse(payload);
  if (!parsed.success) {
    return;
  }
  const { userId, status, tier } = parsed.data;

  if (normalizeKycStatus(status) === 'approved' || status === 'manually_overridden') {
    await removeKycNeededTag(deps, userId, tier, 'kyc approved');
    if (tier !== 'basic') {
      return;
    }
    await tryRemoveTag(deps, { userId, tagKey: 'kyc_pending', reason: 'kyc approved' });
    await tryRemoveTag(deps, { userId, tagKey: 'kyc_rejected', reason: 'kyc approved' });
    return;
  }

  if (tier !== 'basic') {
    return;
  }

  if (status === 'rejected') {
    await tryRemoveTag(deps, { userId, tagKey: 'kyc_pending', reason: 'kyc rejected' });
    const rule = await getEnabledRule(deps, 'kyc_rejected');
    if (rule) {
      await tryAssignTag(deps, {
        userId,
        tagKey: 'kyc_rejected',
        reason: 'kyc verification rejected',
      });
    }
    await evaluateBasicKycNeededOnRejection(deps, userId);
    return;
  }

  if (status === 'resubmission_requested') {
    const rule = await getEnabledRule(deps, 'kyc_pending');
    if (rule) {
      await tryAssignTag(deps, {
        userId,
        tagKey: 'kyc_pending',
        reason: 'kyc re-verification required',
      });
    }
  }
}

export async function onKycReverifyRequired(deps: TagEvaluationDeps, payload: unknown) {
  const parsed = domainEventSchemas['compliance.kyc.reverify_required'].safeParse(payload);
  if (!parsed.success) {
    return;
  }
  const { userId } = parsed.data;
  const rule = await getEnabledRule(deps, 'advanced_kyc_needed');
  if (!rule) {
    return;
  }
  await tryAssignTag(deps, {
    userId,
    tagKey: 'advanced_kyc_needed',
    reason: 'cumulative deposits crossed the re-KYC threshold',
  });
}
