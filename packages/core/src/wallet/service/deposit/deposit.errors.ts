import { makeConflictError, createDomainError } from '@openora/core/server';

export const HeldDepositNotFoundError = makeConflictError(
  'HeldDepositNotFoundError',
  'The deposit is not on hold and cannot be released or refunded',
);

export const DepositStillHeldError = createDomainError<[reason: string]>(
  'DepositStillHeldError',
  (reason) => `The deposit policy still holds this deposit: ${reason}`,
);

export const DepositAlreadyOnLedgerError = makeConflictError(
  'DepositAlreadyOnLedgerError',
  'This deposit is already on the ledger and cannot be credited or refunded by hand',
);

export const DepositAddressUnsupportedError = makeConflictError(
  'DepositAddressUnsupportedError',
  'The bound payment adapter does not support address-based deposits',
);

export const DepositDisabledError = createDomainError(
  'DepositDisabledError',
  (currency, network) =>
    network
      ? `Deposits are disabled for ${currency} on ${network}`
      : `Deposits are disabled for ${currency} on every configured network`,
);

export const BelowMinimumDepositError = createDomainError(
  'BelowMinimumDepositError',
  (amount, minimum, currency, network) =>
    `Deposit of ${amount} ${currency} on ${network} is below the ${minimum} ${currency} minimum`,
);

export const MalformedDepositEventError = createDomainError<[externalId: string]>(
  'MalformedDepositEventError',
  (externalId) => `Deposit event ${externalId || '(empty id)'} carries no usable amount or id`,
);

export const AmbiguousDepositAddressError = createDomainError(
  'AmbiguousDepositAddressError',
  (address, network) =>
    `Deposit address ${address} on ${network ?? 'an unknown network'} is issued to more than one user`,
);
