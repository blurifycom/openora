import { makeConflictError, createDomainError } from '@openora/core/server';

export const WalletRgRestrictedError = makeConflictError(
  'WalletRgRestrictedError',
  'wager is restricted by an active responsible-gambling exclusion',
);

export const WalletBonusEngineUnavailableError = createDomainError<[type: string]>(
  'WalletBonusEngineUnavailableError',
  (type) =>
    `a ${type} credit needs the bonus engine to hold its wagering requirement, and none is bound`,
);

export const WalletBonusGrantRefusedError = createDomainError<[reason: string]>(
  'WalletBonusGrantRefusedError',
  (reason) => `the bonus engine refused the grant behind this credit: ${reason}`,
);

export const WalletBonusSourceRefRequiredError = createDomainError<[type: string]>(
  'WalletBonusSourceRefRequiredError',
  (type) =>
    `a ${type} credit needs a stable providerRef.providerRefId so a retry cannot grant twice`,
);

export const WalletReferralRewardRefRequiredError = createDomainError(
  'WalletReferralRewardRefRequiredError',
  () =>
    'a referral_reward credit needs a stable providerRef.providerRefId so a retry cannot pay twice',
);

export const WalletFeeRefRequiredError = createDomainError<[type: string]>(
  'WalletFeeRefRequiredError',
  (type) => `a ${type} needs a stable providerRef.providerRefId so a retry cannot move it twice`,
);

export const WalletCreditFailedError = createDomainError<[walletId: string, currency: string]>(
  'WalletCreditFailedError',
  (walletId, currency) => `wallet ${walletId} has no ${currency} balance row to credit`,
);

export const WalletBonusConversionError = createDomainError<[walletId: string, currency: string]>(
  'WalletBonusConversionError',
  (walletId, currency) =>
    `wallet ${walletId} has no ${currency} balance row to convert a completed bonus into`,
);

export class DebitRefused extends Error {
  constructor(readonly available: string) {
    super('debit refused');
    this.name = 'DebitRefused';
  }
}

export class ReversalRefused extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}
