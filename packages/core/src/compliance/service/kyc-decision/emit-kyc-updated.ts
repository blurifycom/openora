import type {
  User,
  Player,
  KycTier,
  KycStatus,
  KycStatusTransition,
} from '@openora/core/contracts';
import type { KycDb } from '../kyc-submission/kyc-submission.types.js';
import type { KycDeps } from '../kyc/deps.js';

export async function emitKycUpdated(
  deps: KycDeps,
  trx: KycDb,
  params: {
    userId: User['id'];
    playerId?: Player['id'];
    tier: KycTier;
    status: KycStatus;
    previousStatus: KycStatus | null;
    playerTransition: KycStatusTransition | null;
    actorId: User['id'] | null;
    reason: string | null;
    source: 'vendor' | 'manual' | 'webhook' | 'reverify' | 'exemption';
    auditRecorded?: true;
  },
) {
  if (params.tier === 'basic' && !params.playerTransition && !params.playerId) {
    return;
  }
  if (params.tier === 'advanced' && params.previousStatus === params.status) {
    return;
  }
  await deps.events.emitInTransaction(trx, 'compliance.kyc.updated', {
    userId: params.userId,
    playerId:
      params.playerTransition?.playerId ??
      params.playerId ??
      (await deps.identityReader.getPlayerIdByUserId(params.userId, trx)),
    actorId: params.actorId,
    status: params.status,
    previousStatus:
      params.playerTransition?.previousStatus ?? params.previousStatus ?? 'not_started',
    reason: params.reason,
    source: params.source,
    tier: params.tier,
    ...(params.auditRecorded ? { auditRecorded: true } : {}),
  });
}
