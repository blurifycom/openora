import { mapErrors } from '@openora/core/server';
import { KycVerificationInProgressError } from '../service/shared/shared.errors.js';
import type { KycVerificationService } from '../service/kyc.service.js';

export function submitKyc(
  kyc: KycVerificationService,
  ...submission: Parameters<typeof kyc.submit>
) {
  return mapErrors({ CONFLICT: KycVerificationInProgressError }, () => kyc.submit(...submission));
}
