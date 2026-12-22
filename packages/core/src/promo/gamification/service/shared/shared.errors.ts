import { createDomainError } from '@openora/core/server';

export const PayoutRateUnavailableError = createDomainError<[from: string, to: string]>(
  'PayoutRateUnavailableError',
  (from, to) => `no exchange rate from ${from} to ${to} - retry once available`,
);
