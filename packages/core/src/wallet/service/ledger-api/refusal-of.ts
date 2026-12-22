import {
  type LedgerV1RefusalReason,
  WalletReplayMismatchError,
  LedgerProjectionStaleError,
  RgLimitExceededError,
  MaxBetExceededError,
  GamingUnknownGameError,
  GamingRoundOwnerMismatchError,
  WalletCommandAmountError,
} from '@openora/core/contracts';
import { WalletRgRestrictedError } from '../commands/commands.errors.js';
import { LedgerApiRefusal } from './ledger-api.errors.js';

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

export function refusalOf(err: unknown): LedgerApiRefusal | undefined {
  if (err instanceof LedgerApiRefusal) {
    return err;
  }
  const mapped = REFUSAL_BY_ERROR.find(([type]) => err instanceof type);
  return mapped ? new LedgerApiRefusal(mapped[1]) : undefined;
}
