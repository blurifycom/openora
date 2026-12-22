import type { DrizzleTx } from '@openora/core/server';
import type { SportsbookBetRow } from '../../schema/index.js';
import type { LedgerDeps } from './bet.types.js';

export async function betCurrencyBalance(
  deps: LedgerDeps,
  tx: DrizzleTx,
  bet: SportsbookBetRow,
): Promise<string> {
  const { balances } = await deps.walletReader.getBalances(bet.userId, tx);
  return balances.find((b) => b.currency === bet.currency)?.balance ?? '0';
}
