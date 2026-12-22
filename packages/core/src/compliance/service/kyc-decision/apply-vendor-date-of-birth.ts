import type { User, KycTier } from '@openora/core/contracts';
import type { KycVerificationRow } from '../../schema/index.js';
import type { KycDb } from '../kyc-submission/kyc-submission.types.js';
import type { KycDeps } from '../kyc/deps.js';
import { approvalStands } from '../shared/underage-holds.js';
import type { VendorDateOfBirth } from './vendor-date-of-birth.js';

export async function applyVendorDateOfBirth(
  deps: KycDeps,
  trx: KycDb,
  {
    dob,
    signal,
    approvals,
  }: {
    dob: VendorDateOfBirth;
    signal: { userId: User['id']; playerId: string | null; referenceId: string; tier: KycTier };
    approvals: KycVerificationRow[];
  },
) {
  if (dob.underage) {
    await deps.events.emitInTransaction(trx, 'compliance.kyc.underage_detected', signal);
    return;
  }
  if (dob.dateOfBirth === undefined || !deps.identityReader.getPlayerDateOfBirthByUserId) {
    return;
  }
  if (
    await fillDeclaredDateOfBirth(deps, trx, { dateOfBirth: dob.dateOfBirth, signal, approvals })
  ) {
    return;
  }
  const declared = await deps.identityReader.getPlayerDateOfBirthByUserId(signal.userId, trx);
  if (declared !== null && declared !== dob.dateOfBirth) {
    await deps.events.emitInTransaction(trx, 'compliance.kyc.dob_mismatch_detected', signal);
  }
}

async function fillDeclaredDateOfBirth(
  deps: KycDeps,
  trx: KycDb,
  {
    dateOfBirth,
    signal,
    approvals,
  }: {
    dateOfBirth: string;
    signal: { userId: User['id']; referenceId: string };
    approvals: KycVerificationRow[];
  },
): Promise<boolean> {
  if (!(await approvalStands(trx, signal.userId, approvals))) {
    return false;
  }
  const playerId = await deps.statusWriter.fillDateOfBirth?.(signal.userId, dateOfBirth, trx);
  if (!playerId) {
    return false;
  }
  await deps.audit.recordInTransaction(trx, {
    actorType: 'system',
    action: 'player.profile.updated',
    resourceType: 'player',
    resourceId: playerId,
    before: { dateOfBirth: null },
    after: { dateOfBirth },
    correlationId: signal.referenceId,
  });
  return true;
}
