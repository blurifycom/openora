import type { KycDeps } from './deps.js';

const DEFAULT_PROVIDER = 'mock';

export function kycProvider(deps: KycDeps) {
  return deps.platformConfig?.kyc?.provider ?? DEFAULT_PROVIDER;
}
