import {
  type LedgerV1RefusalReason,
  type LedgerV1Refused,
  type LedgerV1Move,
  WalletReplayMismatchError,
  LedgerProjectionStaleError,
  RgLimitExceededError,
  MaxBetExceededError,
  GamingUnknownGameError,
  GamingRoundOwnerMismatchError,
  WalletCommandAmountError,
} from '@openora/core/contracts';
import { WalletRgRestrictedError } from '../commands/commands.errors.js';

export class LedgerRefusal extends Error {
  constructor(
    readonly reason: LedgerV1RefusalReason,
    readonly available?: string,
    readonly tombstoneRef?: string,
  ) {
    super(`ledger api refused: ${reason}`);
    this.name = 'LedgerRefusal';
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

const REFUSAL_BY_ERROR: ReadonlyArray<
  readonly [new (...args: never[]) => Error, LedgerV1RefusalReason]
> = [
  [WalletReplayMismatchError, 'fingerprint_mismatch'],
  [WalletRgRestrictedError, 'player_blocked'],
  [LedgerProjectionStaleError, 'ledger_unavailable'],
  [RgLimitExceededError, 'limit'],
  [MaxBetExceededError, 'max_bet_exceeded'],
  [GamingUnknownGameError, 'unknown_game'],
  [GamingRoundOwnerMismatchError, 'round_mismatch'],
  [WalletCommandAmountError, 'invalid_amount'],
];

export const STORES_REFUSAL: Readonly<Record<LedgerV1RefusalReason, boolean>> = {
  fingerprint_mismatch: false,
  invalid_amount: false,
  unknown_game: false,
  unknown_product: false,
  round_mismatch: false,
  insufficient_funds: true,
  player_blocked: true,
  ledger_unavailable: false,
  limit: true,
  max_bet_exceeded: true,
  wallet_not_found: true,
  bet_not_found: true,
  already_reversed: true,
};

export function refusalOf(err: unknown): LedgerRefusal | undefined {
  if (err instanceof LedgerRefusal) {
    return err;
  }
  const mapped = REFUSAL_BY_ERROR.find(([type]) => err instanceof type);
  return mapped ? new LedgerRefusal(mapped[1]) : undefined;
}
