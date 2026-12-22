import { sql } from 'drizzle-orm';
import type { KycStatus } from '@openora/core/contracts';
import { type KycVerificationRow, kycVerification } from '../../schema/index.js';

export const UNDERAGE_REASON = 'underage';

export const SUPERSEDED_REASON = 'submission_superseded';

export const KYC_IN_PROGRESS_STATUSES: ReadonlySet<KycStatus> = new Set(['pending', 'not_started']);

type KycDecision = Pick<KycVerificationRow, 'status' | 'decisionReason'>;

export function isHeldUnderage({ status, decisionReason }: KycDecision) {
  return status === 'rejected' && decisionReason === UNDERAGE_REASON;
}

export function isSupersededKycSubmission({
  status,
  decisionReason,
  triggeredBy,
}: KycDecision & Pick<KycVerificationRow, 'triggeredBy'>) {
  return (
    status === 'rejected' && decisionReason === SUPERSEDED_REASON && triggeredBy === 'submission'
  );
}

export const isStandingKycVerification = sql`(
  ${kycVerification.status}, ${kycVerification.decisionReason}, ${kycVerification.triggeredBy}
) is distinct from ('rejected', ${SUPERSEDED_REASON}, 'submission')`;
