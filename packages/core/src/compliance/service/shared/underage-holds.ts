import {
  normalizeKycStatus,
  type AuditWritePort,
  type KycStatusWriter,
  type KycTier,
  type User,
} from '@openora/core/contracts';
import { player } from '@openora/core/pam/schema/profile';
import { createLogger, type DrizzleService } from '@openora/core/server';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { kycVerification, type KycVerificationRow } from '../../schema/index.js';
import {
  isHeldUnderage,
  isStandingKycVerification,
} from '../kyc-submission/is-standing-kyc-verification.js';
import { withKycSubmitLock } from '../kyc-submission/with-kyc-submit-lock.js';
import { type KycDb } from '../kyc-submission/kyc-submission.types.js';
import { KycUnderageDecisionLandedError, PlayerNotFoundError } from './shared.errors.js';

const logger = createLogger('compliance-kyc');

export type UnderageHolds = ReadonlySet<KycVerificationRow['id']>;

type LockedPlayer = NonNullable<Awaited<ReturnType<typeof lockPlayerRow>>>;

export async function lockPlayerRow(tx: KycDb, userId: User['id']) {
  const [row] = await tx
    .select({ id: player.id, kycStatus: player.kycStatus })
    .from(player)
    .where(eq(player.userId, userId))
    .for('update');
  return row;
}

export async function requirePlayerRowForUpdate(tx: KycDb, userId: User['id']) {
  const row = await lockPlayerRow(tx, userId);
  if (!row) {
    throw new PlayerNotFoundError(userId);
  }
  return row;
}

export async function latestVerification(db: KycDb, userId: User['id'], tier: KycTier) {
  const [row] = await db
    .select()
    .from(kycVerification)
    .where(
      and(
        eq(kycVerification.userId, userId),
        eq(kycVerification.tier, tier),
        isStandingKycVerification,
      ),
    )
    .orderBy(desc(kycVerification.createdAt))
    .limit(1);
  return row ?? null;
}

export async function isReverifyCandidate(
  db: KycDb,
  userId: User['id'],
  current: Pick<LockedPlayer, 'kycStatus'> | undefined,
) {
  if (!current || normalizeKycStatus(current.kycStatus) !== 'approved') {
    return false;
  }
  const latest = await latestVerification(db, userId, 'basic');
  if (latest?.triggeredBy === 'exemption') {
    return false;
  }
  return !(latest?.triggeredBy === 'manual' && latest.status === 'approved');
}

async function standingVerifications(db: KycDb, userIds: User['id'][]) {
  return db
    .selectDistinctOn([kycVerification.userId, kycVerification.tier])
    .from(kycVerification)
    .where(and(inArray(kycVerification.userId, userIds), isStandingKycVerification))
    .orderBy(kycVerification.userId, kycVerification.tier, desc(kycVerification.createdAt));
}

export async function underageHolds(db: KycDb, userIds: User['id'][]): Promise<UnderageHolds> {
  const standing = await standingVerifications(db, userIds);
  return new Set(standing.filter(isHeldUnderage).map((row) => row.id));
}

export async function underageHoldsOfReference(db: KycDb, referenceId: string) {
  const owners = await db
    .selectDistinct({ userId: kycVerification.userId })
    .from(kycVerification)
    .where(eq(kycVerification.referenceId, referenceId));
  return underageHolds(
    db,
    owners.map((owner) => owner.userId),
  );
}

export async function underageLandedSince(
  trx: KycDb,
  userId: User['id'],
  heldBefore: UnderageHolds,
) {
  const holds = await underageHolds(trx, [userId]);
  return [...holds].some((id) => !heldBefore.has(id));
}

export async function withStaffDecisionLock<T>(
  db: DrizzleService['db'],
  { userId, tier, heldBefore }: { userId: User['id']; tier: KycTier; heldBefore?: UnderageHolds },
  decide: (trx: KycDb, current: LockedPlayer) => Promise<T>,
): Promise<T> {
  const knownHolds = heldBefore ?? (await underageHolds(db, [userId]));
  return withKycSubmitLock(db, userId, tier, async (trx) => {
    const current = await requirePlayerRowForUpdate(trx, userId);
    if (await underageLandedSince(trx, userId, knownHolds)) {
      throw new KycUnderageDecisionLandedError();
    }
    return decide(trx, current);
  });
}

export async function approvalStands(
  trx: KycDb,
  userId: User['id'],
  approvals: KycVerificationRow[],
): Promise<boolean> {
  if (approvals.length === 0 || !(await lockPlayerRow(trx, userId))) {
    return false;
  }
  const latest = await standingVerifications(trx, [userId]);
  const basicPassed = latest.some(
    (row) =>
      row.tier === 'basic' &&
      (normalizeKycStatus(row.status) === 'approved' || row.status === 'manually_overridden'),
  );
  return (
    basicPassed &&
    !latest.some(isHeldUnderage) &&
    approvals.some((approval) => latest.some((row) => row.id === approval.id))
  );
}

export async function auditDecisionNotApplied(
  trx: KycDb,
  audit: AuditWritePort,
  {
    userId,
    tier,
    status,
    source,
    reason,
  }: Pick<KycVerificationRow, 'userId' | 'tier' | 'status'> & {
    source: Parameters<KycStatusWriter['setStatus']>[2]['source'];
    reason: 'underage_decision_landed' | 'newer_verification_stands';
  },
) {
  logger.warn({ userId, tier, status, source, reason }, 'KYC decision not applied to the player');
  const current = await lockPlayerRow(trx, userId);
  await audit.recordInTransaction(trx, {
    actorType: 'system',
    action: 'compliance.kyc.decision_not_applied',
    resourceType: 'player',
    resourceId: current?.id ?? userId,
    after: { kycStatus: status, tier, source, reason },
    result: 'failure',
  });
}
