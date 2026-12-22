import { makeNotFoundError, makeConflictError, createDomainError } from '@openora/core/server';

export const WithdrawalNotFoundError = makeNotFoundError('Withdrawal');

export const WithdrawalNotPendingError = makeConflictError(
  'WithdrawalNotPendingError',
  'Withdrawal is not pending and cannot be reviewed',
);

export const KycRequiredError = makeConflictError(
  'KycRequiredError',
  'KYC verification required before withdrawal',
);

export const WithdrawalLockedError = makeConflictError(
  'WithdrawalLockedError',
  'Withdrawals are on hold for this account. Please contact support',
  { reason: 'withdrawal_locked' },
);

export const WithdrawalHeldError = makeConflictError(
  'WithdrawalHeldError',
  'Withdrawals are on hold for this account. Please contact support',
  { reason: 'withdrawal_held' },
);

export class WithdrawalPinRequiredError extends Error {
  readonly data = { reason: 'withdrawal_pin_required' };
  constructor() {
    super('Enter your Withdrawal PIN to confirm');
    this.name = 'WithdrawalPinRequiredError';
  }
}

export class WithdrawalPinIncorrectError extends Error {
  readonly data: { reason: string; attemptsLeft: number };
  constructor(attemptsLeft: number) {
    super(`Incorrect PIN. ${attemptsLeft} attempts left`);
    this.name = 'WithdrawalPinIncorrectError';
    this.data = { reason: 'withdrawal_pin_incorrect', attemptsLeft };
  }
}

export class WithdrawalPinLockedError extends Error {
  readonly data: { reason: string; lockedUntil: string };
  constructor(lockedUntil: Date) {
    super('Too many incorrect attempts. Withdrawals are locked for 30 minutes');
    this.name = 'WithdrawalPinLockedError';
    this.data = { reason: 'withdrawal_pin_locked', lockedUntil: lockedUntil.toISOString() };
  }
}

export class DestinationAddressCoolingDownError extends Error {
  readonly data: { reason: string; usableFrom?: string };
  constructor(usableFrom: Date | null) {
    super(
      usableFrom
        ? `This address can be used for withdrawals from ${usableFrom.toISOString()}`
        : 'Save this address first',
    );
    this.name = 'DestinationAddressCoolingDownError';
    this.data = usableFrom
      ? { reason: 'withdrawal_address_cooling_down', usableFrom: usableFrom.toISOString() }
      : { reason: 'withdrawal_address_not_saved' };
  }
}

export const WithdrawalAmountNotAboveFeeError = createDomainError<
  [amount: string, fee: string, currency: string]
>(
  'WithdrawalAmountNotAboveFeeError',
  (amount, fee, currency) =>
    `Withdrawal of ${amount} ${currency} does not exceed the ${fee} ${currency} network fee`,
);

export const WithdrawalPrecisionError = createDomainError<
  [amount: string, currency: string, network: string, decimals: number]
>(
  'WithdrawalPrecisionError',
  (amount, currency, network, decimals) =>
    `${amount} ${currency} has more than ${decimals} decimal places, the most ${network} can pay out`,
);

export const DestinationAddressRequiredError = makeConflictError(
  'DestinationAddressRequiredError',
  'A destination address is required for a crypto-rail withdrawal',
);

export const WithdrawalDisabledError = createDomainError(
  'WithdrawalDisabledError',
  (currency) => `Withdrawals are disabled for ${currency} on every configured network`,
);

export const BelowMinimumWithdrawalError = createDomainError(
  'BelowMinimumWithdrawalError',
  (amount, minimum, currency, network) =>
    `Withdrawal of ${amount} ${currency} on ${network} is below the ${minimum} ${currency} minimum`,
);
