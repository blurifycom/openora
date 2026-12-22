import type { ClientMeta, KycResult } from '@openora/core/contracts';
import type { DrizzleService, DrizzleTx } from '@openora/core/server';
import type { SubmitKycInput } from '../../contract/index.js';
import type { KycSubmissionClaim, KycVerification } from '../../schema/index.js';

export type KycDb = DrizzleService['db'] | DrizzleTx;

export type KycSubmission = {
  claim: KycSubmissionClaim;
  input: SubmitKycInput;
  meta?: ClientMeta;
  result: KycResult;
};

export type RecordedKycSubmission = Pick<KycSubmission, 'meta'> & {
  previous: KycVerification | null;
  row: KycVerification;
};

export type KycSubmissionOutcome = Pick<
  KycVerification,
  | 'provider'
  | 'referenceId'
  | 'status'
  | 'documentTypes'
  | 'decisionReason'
  | 'checks'
  | 'decidedAt'
>;
