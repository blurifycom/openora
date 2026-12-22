import { domainEventSchemas } from '@openora/core/contracts';
import { SYSTEM_ACTOR_ID } from '@openora/core/pam/contracts/tag';
import {
  PlayerNotFoundError,
  AmlSubjectMismatchError,
  TagAlreadyInUseError,
} from '../assignment/assignment.errors.js';
import { replacePlayerTag } from '../assignment/remove-player-tag.js';
import type { TagEvaluationDeps } from './tag-evaluation-deps.js';
import {
  getEnabledRule,
  tryAssignTag,
  tagEvaluationLogger,
  tryAssignPlayerTag,
  tryRemoveTag,
} from './try-assign-tag.js';

export function amlHighRiskReason(riskScore: string | null, category: string | null): string {
  const details = [
    riskScore === null ? null : `score ${riskScore}`,
    category === null ? null : `category ${category}`,
  ].filter((detail) => detail !== null);
  const suffix = details.length > 0 ? ` (${details.join(', ')})` : '';
  return `AML screening flagged a high-risk transfer${suffix}`;
}

export async function onKycHighRiskSignalDetected(deps: TagEvaluationDeps, payload: unknown) {
  const parsed = domainEventSchemas['compliance.kyc.high_risk_signal_detected'].safeParse(payload);
  if (!parsed.success) {
    return;
  }
  const { userId } = parsed.data;
  const rule = await getEnabledRule(deps, 'high_risk');
  if (!rule) {
    return;
  }
  await tryAssignTag(deps, {
    userId,
    tagKey: 'high_risk',
    reason: 'kyc device/IP screening flagged high risk',
  });
}

export async function onAmlHighRiskDetected(deps: TagEvaluationDeps, payload: unknown) {
  const { userId, referenceId, source, riskScore, category, ...named } =
    domainEventSchemas['compliance.aml.high_risk_detected'].parse(payload);
  const playerId = await deps.identityReader.getPlayerIdByUserId(userId);
  if (!playerId) {
    throw new PlayerNotFoundError(userId);
  }
  if (named.playerId !== null && named.playerId !== playerId) {
    tagEvaluationLogger.error(
      { userId, playerId, namedPlayerId: named.playerId, referenceId },
      'AML high-risk transfer names another player; left untagged',
    );
    throw new AmlSubjectMismatchError();
  }
  await tryAssignPlayerTag(deps, {
    playerId,
    tagKey: 'high_risk',
    reason: amlHighRiskReason(riskScore, category),
    assignMetadata: {
      amountBreach: null,
      countBreach: null,
      amlScreening: { source, referenceId, riskScore, category },
    },
  });
}

export async function onKycUnderageDetected(deps: TagEvaluationDeps, payload: unknown) {
  const { userId } = domainEventSchemas['compliance.kyc.underage_detected'].parse(payload);
  const playerId = await deps.identityReader.getPlayerIdByUserId(userId);
  if (!playerId) {
    throw new PlayerNotFoundError(userId);
  }
  await tryAssignPlayerTag(deps, {
    playerId,
    tagKey: 'age_verification_review',
    reason: 'kyc document shows the player under the minimum age',
  });
}

export async function onKycDobMismatchDetected(deps: TagEvaluationDeps, payload: unknown) {
  const { userId } = domainEventSchemas['compliance.kyc.dob_mismatch_detected'].parse(payload);
  await tryAssignTag(deps, {
    userId,
    tagKey: 'kyc_dob_mismatch',
    reason: 'kyc document date of birth differs from the declared one',
  });
}

export async function onSelfExclusionActivated(deps: TagEvaluationDeps, payload: unknown) {
  const { userId } = domainEventSchemas['rg.self_exclusion.activated'].parse(payload);
  await tryAssignTag(deps, {
    userId,
    tagKey: 'self_excluded',
    reason: 'self-exclusion activated',
  });
}

export async function onSelfExclusionLifted(deps: TagEvaluationDeps, payload: unknown) {
  const { userId } = domainEventSchemas['rg.self_exclusion.lifted'].parse(payload);
  await tryRemoveTag(deps, { userId, tagKey: 'self_excluded', reason: 'self-exclusion lifted' });
}

export async function onPlayerLevelChanged(deps: TagEvaluationDeps, payload: unknown) {
  const { userId, newLevel } = domainEventSchemas['player.level.changed'].parse(payload);
  const playerId = await deps.identityReader.getPlayerIdByUserId(userId);
  if (!playerId) {
    return;
  }
  try {
    await replacePlayerTag(deps.tag, {
      playerId,
      tagKey: 'level',
      removalReason: 'player level changed',
      assignReason: `player level set to ${newLevel}`,
      assignActor: 'scheduled',
      assignActorUserId: SYSTEM_ACTOR_ID,
    });
  } catch (e) {
    if (e instanceof TagAlreadyInUseError) {
      return;
    }
    throw e;
  }
}
