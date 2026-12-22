import { makeConflictError, createDomainError } from '@openora/core/server';

export const DestinationAddressNotWhitelistedError = makeConflictError(
  'DestinationAddressNotWhitelistedError',
  'This payout address is not approved for withdrawals. Save it in your address book first',
);

export const WithdrawalAddressAlreadyExistsError = makeConflictError(
  'WithdrawalAddressAlreadyExistsError',
  'This address is already saved for that currency and network',
);

export const WithdrawalAddressLimitReachedError = createDomainError<[limit: number]>(
  'WithdrawalAddressLimitReachedError',
  (limit) => `A player may save at most ${limit} withdrawal addresses`,
);
