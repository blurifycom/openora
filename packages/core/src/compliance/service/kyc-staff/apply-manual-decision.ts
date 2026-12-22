import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import type { User, KycStatus, KycTier } from '@openora/core/contracts';
import { findOneOrThrow } from '@openora/core/server';
import { kycVerification } from '../../schema/index.js';
import { applyStandingStatus } from '../kyc-decision/apply-standing-status.js';
import type { KycDb } from '../kyc-submission/kyc-submission.types.js';
import type { KycDeps } from '../kyc/deps.js';
import { KycVerificationNotFoundError } from '../kyc/kyc.errors.js';
import { toKycDto } from '../kyc/to-kyc-dto.js';

const MANUAL_PROVIDER = 'manual';

export async function applyManualDecision(
  deps: KycDeps,
  trx: KycDb,
  params: {
    userId: User['id'];
    status: KycStatus;
    reason: string;
    actorId: User['id'];
    tier: KycTier;
    referenceIdPrefix: string;
    decidedAt: Date | null;
  },
) {
  const inserted = findOneOrThrow(
    await trx
      .insert(kycVerification)
      .values({
        userId: params.userId,
        provider: MANUAL_PROVIDER,
        referenceId: `${params.referenceIdPrefix}-${params.userId}-${randomUUID()}`,
        tier: params.tier,
        status: params.status,
        documentTypes: [],
        triggeredBy: 'manual',
        decisionReason: params.reason,
        decidedAt: params.decidedAt,
        createdAt: sql`clock_timestamp()`,
      })
      .returning(),
    new KycVerificationNotFoundError(params.userId),
  );
  const playerTransition = await applyStandingStatus(deps, trx, inserted, {
    actorId: params.actorId,
    reason: params.reason,
    source: 'manual',
  });
  return { row: toKycDto(inserted), playerTransition };
}
