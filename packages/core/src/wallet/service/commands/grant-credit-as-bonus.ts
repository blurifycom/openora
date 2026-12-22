import { type WalletCreditArgs, type WalletCreditOutcome } from '@openora/core/contracts';
import type { DrizzleDb } from '@openora/core/server';
import type { Wallet } from '../../schema/index.js';
import type { TransferCreditType } from '../ledger-row/write-transfer-credit-row.js';
import { balanceKey } from '../shared/balance-key.js';
import { readWalletBalance } from '../shared/read-wallet-balance.js';
import {
  WalletBonusSourceRefRequiredError,
  WalletBonusEngineUnavailableError,
  WalletBonusGrantRefusedError,
} from './commands.errors.js';
import type { WalletCommandsDeps } from './deps.js';

export async function grantCreditAsBonus(
  deps: WalletCommandsDeps,
  txn: DrizzleDb,
  {
    args: { userId, amount, currency, type, providerRef, terms },
    walletId,
    source,
  }: {
    args: WalletCreditArgs;
    walletId: Wallet['id'];
    source: TransferCreditType;
  },
): Promise<WalletCreditOutcome> {
  if (!deps.ports.bonusGrants) {
    throw new WalletBonusEngineUnavailableError(type);
  }
  if (!providerRef?.providerRefId) {
    throw new WalletBonusSourceRefRequiredError(type);
  }
  const granted = await deps.ports.bonusGrants.grant(txn, {
    userId,
    currency: balanceKey(currency),
    amount,
    source,
    sourceRef: providerRef.providerRefId,
    actor: { type: 'system' },
    terms,
  });
  if (!granted.ok) {
    throw new WalletBonusGrantRefusedError(granted.reason);
  }
  return {
    ok: true,
    moved: false,
    newBalance: await readWalletBalance(txn, walletId, balanceKey(currency)),
  };
}
