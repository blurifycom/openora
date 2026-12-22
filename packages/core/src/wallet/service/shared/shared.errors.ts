import { makeNotFoundError, createDomainError, makeConflictError } from '@openora/core/server';

export const WalletNotFoundError = makeNotFoundError('Wallet');

export const PlayerNotFoundError = makeNotFoundError('Player');

export const InsufficientBalanceError = createDomainError<[available: string, requested: string]>(
  'InsufficientBalanceError',
  (available, requested) => `Insufficient balance: available ${available}, requested ${requested}`,
);

export const WalletReferenceRateUnavailableError = createDomainError<
  [currency: string, referenceCurrency: string]
>(
  'WalletReferenceRateUnavailableError',
  (currency, referenceCurrency) =>
    `no fresh ${currency}/${referenceCurrency} exchange rate to record this transaction's reference value`,
);

export const UnsupportedAmountCurrencyError = createDomainError<[currency: string]>(
  'UnsupportedAmountCurrencyError',
  (currency) => `Currency is not offered by this operator: ${currency}`,
);

export const AddressBlockedError = createDomainError<[]>(
  'AddressBlockedError',
  () => 'this request is not available from your network address',
  { code: 'ADDRESS_BLOCKED' },
);

export const IdempotencyKeyReuseError = makeConflictError(
  'IdempotencyKeyReuseError',
  'Idempotency key was already used with a different amount',
);

export const WalletAssetUnknownProviderError = makeConflictError(
  'WalletAssetUnknownProviderError',
  'providerName is not a registered payment provider',
);

export const AmbiguousNetworkError = createDomainError(
  'AmbiguousNetworkError',
  (currency, networks) =>
    `Currency ${currency} settles on several networks (${networks}) - a network is required`,
);

export const UnsupportedNetworkError = createDomainError(
  'UnsupportedNetworkError',
  (currency, network) => `Currency ${currency} is not settled on network ${network}`,
);
