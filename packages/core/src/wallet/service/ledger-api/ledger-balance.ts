import { eq } from 'drizzle-orm';
import {
  type LedgerV1BalanceArgs,
  type LedgerV1BalanceOutcome,
  LedgerV1BalanceArgsSchema,
  type WalletCommands,
  type Uuid,
  type BonusCompletion,
  WALLET_BET_ALREADY_REVERSED,
  WALLET_REVERSAL_UNMATCHED,
} from '@openora/core/contracts';
import type { DrizzleTx } from '@openora/core/server';
import { wallet } from '../../schema/index.js';
import { readWalletBalance } from '../shared/read-wallet-balance.js';
import type { LedgerApiContext } from './deps.js';
import { LedgerApiRefusal, WalletLevelReplay } from './ledger-api.errors.js';

export async function ledgerBalance(
  deps: LedgerApiContext,
  input: LedgerV1BalanceArgs,
): Promise<LedgerV1BalanceOutcome> {
  const { userId, currency } = LedgerV1BalanceArgsSchema.parse(input);
  const [row] = await deps.deps.drizzle.db
    .select({ id: wallet.id })
    .from(wallet)
    .where(eq(wallet.userId, userId));
  if (!row) {
    return { status: 'refused', reason: 'wallet_not_found' };
  }
  return {
    status: 'ok',
    balance: await readWalletBalance(deps.deps.drizzle.db, row.id, currency),
    currency,
  };
}

export function assertCredited(
  credit: Awaited<ReturnType<WalletCommands['credit']>>,
  roundId: Uuid,
  currency: string,
): { transactionId: string; newBalance: string; completed?: BonusCompletion[] } {
  if (!credit.ok) {
    if (credit.reason === 'wallet not found') {
      throw new LedgerApiRefusal('wallet_not_found');
    }
    if (credit.reason === WALLET_BET_ALREADY_REVERSED) {
      throw new LedgerApiRefusal('already_reversed');
    }
    if (credit.reason === WALLET_REVERSAL_UNMATCHED) {
      throw new LedgerApiRefusal('bet_not_found');
    }
    throw new Error(`ledger api: credit refused: ${credit.reason}`);
  }
  if (!credit.moved) {
    throw new WalletLevelReplay({
      transactionId: credit.replayedTransactionId ?? null,
      reversalTransactionId: null,
      roundId,
      balance: credit.newBalance,
      currency,
    });
  }
  return credit;
}

export async function readLedgerBalance(
  tx: DrizzleTx,
  userId: Uuid,
  currency: string,
): Promise<string> {
  const [row] = await tx.select({ id: wallet.id }).from(wallet).where(eq(wallet.userId, userId));
  if (!row) {
    throw new LedgerApiRefusal('wallet_not_found');
  }
  return readWalletBalance(tx, row.id, currency);
}
