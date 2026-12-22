import { type KycStatus, normalizeKycStatus } from '@openora/core/contracts';

export function isDecided(status: KycStatus) {
  const normalized = normalizeKycStatus(status);
  return (
    normalized === 'approved' || normalized === 'rejected' || normalized === 'manually_overridden'
  );
}
