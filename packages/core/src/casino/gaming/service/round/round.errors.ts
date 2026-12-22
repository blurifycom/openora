import type { GameGeoDecision } from '@openora/core/contracts';
import { makeNotFoundError, makeConflictError, createDomainError } from '@openora/core/server';

export const GameRoundNotFoundError = makeNotFoundError('GameRound');

export const RgRestrictedError = makeConflictError(
  'RgRestrictedError',
  'play is restricted by an active responsible-gambling exclusion',
);

export type GameGeoRestrictedData = Pick<
  Extract<GameGeoDecision, { allowed: false }>,
  'reason' | 'countryCode'
>;

export class GameGeoRestrictedError extends Error {
  readonly data: GameGeoRestrictedData;

  constructor(decision: Extract<GameGeoDecision, { allowed: false }>) {
    super(`Game cannot be started from this location (${decision.reason})`);
    this.name = 'GameGeoRestrictedError';
    this.data = { reason: decision.reason, countryCode: decision.countryCode };
  }
}

export const InsufficientBalanceError = createDomainError<[available: string, requested: string]>(
  'InsufficientBalanceError',
  (available, requested) => `Insufficient balance: available ${available}, requested ${requested}`,
);

export const WinCreditFailedError = createDomainError<[roundId: string, reason: string]>(
  'WinCreditFailedError',
  (roundId, reason) => `win credit failed for round ${roundId}: ${reason}`,
);

export const WinAmountInvalidError = createDomainError<[roundId: string, winAmount: string]>(
  'WinAmountInvalidError',
  (roundId, winAmount) =>
    `round ${roundId} won ${JSON.stringify(winAmount)}, which is not a decimal with at most 18 places`,
);
