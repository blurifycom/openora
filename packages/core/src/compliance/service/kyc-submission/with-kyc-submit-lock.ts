import { eq } from 'drizzle-orm';
import type { User, KycTier } from '@openora/core/contracts';
import {
  type DrizzleService,
  type DrizzleTx,
  withAdvisoryXactLock,
  withAdvisoryXactLocks,
} from '@openora/core/server';
import { type KycVerificationRow, kycVerification } from '../../schema/index.js';

const submitLockKey = (userId: User['id'], tier: KycTier) => `kyc-submit:${userId}:${tier}`;

export function withKycSubmitLock<T>(
  db: DrizzleService['db'],
  userId: User['id'],
  tier: KycTier,
  fn: (trx: DrizzleTx) => Promise<T>,
) {
  return db.transaction((trx) =>
    withAdvisoryXactLock(trx, submitLockKey(userId, tier), () => fn(trx)),
  );
}

export function withKycReferenceLock<T>(
  db: DrizzleService['db'],
  referenceId: KycVerificationRow['referenceId'],
  fn: (trx: DrizzleTx) => Promise<T>,
) {
  return db.transaction(async (trx) => {
    const holders = await trx
      .selectDistinct({ userId: kycVerification.userId, tier: kycVerification.tier })
      .from(kycVerification)
      .where(eq(kycVerification.referenceId, referenceId));
    return withAdvisoryXactLocks(
      trx,
      holders.map(({ userId, tier }) => submitLockKey(userId, tier)),
      () => fn(trx),
    );
  });
}
