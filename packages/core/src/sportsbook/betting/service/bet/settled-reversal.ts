import type { WagerReversalArgs } from '@openora/core/contracts';
import type { SportsbookBetRow } from '../../schema/index.js';
import type { TxKey, BetKey } from './bet.types.js';
import { walletRef } from './wallet-ref.js';

export function settledReversal(bet: SportsbookBetRow, args: TxKey & BetKey): WagerReversalArgs {
  const ref = walletRef(args);
  return {
    userId: bet.userId,
    currency: bet.currency,
    round: { providerName: ref.providerName, externalRoundId: ref.externalRoundId },
    realAmount: bet.cashStake,
  };
}
