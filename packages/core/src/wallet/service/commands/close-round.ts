import type { WalletCloseRoundArgs, BonusCompletion } from '@openora/core/contracts';
import type { DrizzleDb } from '@openora/core/server';
import { selectWallet } from '../ledger-row/lock-wallets.js';
import { balanceKey } from '../shared/balance-key.js';
import { readWalletBalanceForUpdate } from '../shared/read-wallet-balance.js';
import { tracks } from '../turnover-round/stake-stamp.js';
import { settleRound } from '../turnover-round/settle-round.js';
import { convertAll } from './convert-all.js';
import { type WalletCommandsDeps, activeTurnover } from './deps.js';

export async function closeRound(
  deps: WalletCommandsDeps,
  tx: unknown,
  { userId, currency, providerRef }: WalletCloseRoundArgs,
): Promise<{ completed: BonusCompletion[]; newBalance: string | null }> {
  const txn = tx as DrizzleDb;
  const turnover = activeTurnover(deps);
  const bonusWagering = deps.ports.bonusWagering;
  if (!bonusWagering && !(await (turnover && tracks(txn, userId)))) {
    return { completed: [], newBalance: null };
  }
  const row = await selectWallet(txn, userId, true);
  if (!row) {
    return { completed: [], newBalance: null };
  }
  const key = balanceKey(currency);
  const realBalance = await readWalletBalanceForUpdate(txn, row.id, key);
  const closed = bonusWagering
    ? await bonusWagering.closeRound(txn, {
        userId,
        currency: key,
        providerName: providerRef.providerName,
        externalRoundId: providerRef.externalRoundId,
        realBalance,
      })
    : undefined;
  const completed = closed?.completed ?? [];
  const newBalance = closed
    ? await convertAll(deps, txn, {
        debitRow: { ...row, currency: key },
        completed,
        balance: realBalance,
      })
    : null;
  if (turnover) {
    await settleRound(turnover, txn, {
      userId,
      walletId: row.id,
      currency: key,
      providerName: providerRef.providerName,
      externalRoundId: providerRef.externalRoundId,
    });
  }
  return { completed, newBalance };
}
