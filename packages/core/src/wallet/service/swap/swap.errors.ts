import { makeConflictError, createDomainError } from '@openora/core/server';

export const SwapUnavailableError = makeConflictError(
  'SwapUnavailableError',
  'no swap vendor is configured',
);

export const SwapPairUnsupportedError = createDomainError<[from: string, to: string]>(
  'SwapPairUnsupportedError',
  (from, to) => `swap pair ${from}->${to} is not supported`,
);

export const SwapFillAmountMissingError = createDomainError<[externalId: string]>(
  'SwapFillAmountMissingError',
  (externalId) => `swap ${externalId} completed without a fill amount`,
);
