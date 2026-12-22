import { eq } from 'drizzle-orm';
import type { MovableFundsArgs, MovableFunds } from '@openora/core/contracts';
import { type DrizzleDb, isPositiveMoney } from '@openora/core/server';
import { wallet } from '../../schema/index.js';
import { type WalletCommandsDeps, activeTurnover } from '../commands/deps.js';
import { balanceKey } from '../shared/balance-key.js';
import { readWalletBalanceForUpdate } from '../shared/read-wallet-balance.js';
import { refusal } from '../turnover/assert-outflow.js';

export async function movableFunds(
  deps: WalletCommandsDeps,
  tx: unknown,
  { userId, currency }: MovableFundsArgs,
): Promise<MovableFunds> {
  const txn = tx as DrizzleDb;
  const key = balanceKey(currency);
  const [row] = await txn.select().from(wallet).where(eq(wallet.userId, userId)).for('update');
  if (!row) {
    return { real: '0', locked: '0', free: '0' };
  }
  const real = await readWalletBalanceForUpdate(txn, row.id, key);
  const bonus = deps.ports.bonusFundLocks
    ? await deps.ports.bonusFundLocks.lockedFunds(txn, {
        userId,
        currency: key,
        realBalance: real,
      })
    : { locked: '0', free: real };
  const turnover = activeTurnover(deps);
  if (turnover && (await refusal(turnover, txn, { userId, outflow: 'transfer' }))) {
    return isPositiveMoney(real)
      ? { real, locked: real, free: '0', lockedBy: 'turnover' }
      : { real, locked: real, free: '0' };
  }
  return isPositiveMoney(bonus.locked) ? { real, ...bonus, lockedBy: 'bonus' } : { real, ...bonus };
}
