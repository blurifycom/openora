import type { LedgerV1RefusalReason, LedgerV1Refused, LedgerV1Move } from '@openora/core/contracts';
import { createDomainError } from '@openora/core/server';

export class LedgerApiRefusal extends createDomainError<[reason: LedgerV1RefusalReason]>(
  'LedgerRefusal',
  (reason) => `ledger api refused: ${reason}`,
) {
  constructor(
    readonly reason: LedgerV1RefusalReason,
    readonly available?: string,
    readonly tombstoneRef?: string,
  ) {
    super(reason);
  }

  toAnswer(): LedgerV1Refused {
    return {
      status: 'refused',
      reason: this.reason,
      ...(this.available === undefined ? {} : { available: this.available }),
    };
  }
}

export class WalletLevelReplay extends Error {
  constructor(readonly move: LedgerV1Move) {
    super('ledger api: wallet replayed the key');
    this.name = 'WalletLevelReplay';
  }
}
