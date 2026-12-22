import type { WalletCorrectionDebitArgs } from '@openora/core/contracts';
import { SPORTSBOOK_WALLET_PROVIDER_PREFIX } from '../../contract/index.js';
import type { TxKey, BetKey } from './bet.types.js';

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
