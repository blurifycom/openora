import { mapErrors } from '@openora/core/server';
import { KycVerificationInProgressError } from '../service/shared/shared.errors.js';
import { submitKycVerification } from '../service/kyc-submission/submit-kyc-verification.js';

export function submitKyc(...submission: Parameters<typeof submitKycVerification>) {
  return mapErrors({ CONFLICT: KycVerificationInProgressError }, () =>
    submitKycVerification(...submission),
  );
}
