import type { ClientMeta, KycResult } from '@openora/core/contracts';
import type { DrizzleService, DrizzleTx } from '@openora/core/server';
import type { SubmitKycInput } from '../../contract/index.js';
import type { KycSubmissionClaim, KycVerificationRow } from '../../schema/index.js';

export type KycDb = DrizzleService['db'] | DrizzleTx;

export type KycSubmission = {
  claim: KycSubmissionClaim;
  input: SubmitKycInput;
  meta?: ClientMeta;
  result: KycResult;
};

export type RecordedKycSubmission = Pick<KycSubmission, 'meta'> & {
  previous: KycVerificationRow | null;
  row: KycVerificationRow;
};

export type KycSubmissionOutcome = Pick<
  KycVerificationRow,
  | 'provider'
  | 'referenceId'
  | 'status'
  | 'documentTypes'
  | 'decisionReason'
  | 'checks'
  | 'decidedAt'
>;
