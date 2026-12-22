import type { KycStatusWriter } from '@openora/core/contracts';
import type { KycVerificationRow } from '../../schema/index.js';
import type { KycDb } from '../kyc-submission/kyc-submission.types.js';
import type { KycDeps } from '../kyc/deps.js';
import { latestVerification, auditDecisionNotApplied } from '../shared/underage-holds.js';

export async function applyStandingStatus(
  deps: KycDeps,
  trx: KycDb,
  row: KycVerificationRow,
  change: Parameters<KycStatusWriter['setStatus']>[2],
) {
  if (row.tier !== 'basic') {
    return null;
  }
  const latest = await latestVerification(trx, row.userId, 'basic');
  if (latest?.id !== row.id) {
    await auditDecisionNotApplied(trx, deps.audit, {
      ...row,
      source: change.source,
      reason: 'newer_verification_stands',
    });
    return null;
  }
  return deps.statusWriter.setStatus(row.userId, row.status, change, trx);
}
