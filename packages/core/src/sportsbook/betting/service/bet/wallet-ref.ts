import type { WalletCorrectionDebitArgs, WagerReversalArgs } from '@openora/core/contracts';
import { SPORTSBOOK_WALLET_PROVIDER_PREFIX } from '../../contract/index.js';
import type { TxKey, BetKey } from './bet.types.js';
import type { SportsbookBetRow } from '../../schema/index.js';

export function walletRef({
  provider,
  providerTxId,
  providerBetId,
}: TxKey & BetKey): WalletCorrectionDebitArgs['providerRef'] {
  return {
    providerName: `${SPORTSBOOK_WALLET_PROVIDER_PREFIX}${provider}`,
    providerRefId: `tx:${providerTxId}`,
    externalRoundId: providerBetId,
  };
}

export function settledReversal(bet: SportsbookBetRow, args: TxKey & BetKey): WagerReversalArgs {
  const ref = walletRef(args);
  return {
    userId: bet.userId,
    currency: bet.currency,
    round: { providerName: ref.providerName, externalRoundId: ref.externalRoundId },
    realAmount: bet.cashStake,
  };
}
