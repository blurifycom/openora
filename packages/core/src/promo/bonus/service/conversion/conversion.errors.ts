import { makeConflictError } from '@openora/core/server';

export const TransferGrantConversionUnavailableError = makeConflictError(
  'TransferGrantConversionUnavailableError',
  'Transfer grants convert into turnover-locked cash only while the turnover requirement is on',
  { reason: 'turnover_disabled' },
);

export const TransferGrantConversionWalletUnavailableError = makeConflictError(
  'TransferGrantConversionWalletUnavailableError',
  'Transfer grants cannot convert: this process has no wallet commands bound',
  { reason: 'wallet_unavailable' },
);

export class TransferGrantCreditRefusedError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(`grant conversion credit refused: ${reason}`);
    this.name = 'TransferGrantCreditRefusedError';
    this.reason = reason;
  }
}
