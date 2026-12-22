import { type User, type LockedFunds, withTurnoverLock } from '@openora/core/contracts';
import { type DrizzleDb, MONEY_ZERO } from '@openora/core/server';
import { balanceKey } from '../shared/balance-key.js';
import type { WalletDeps } from '../shared/deps.js';
import { resolveWalletBalance, readWalletBalances } from '../shared/read-wallet-balance.js';
import { turnoverOn } from '../turnover/deps.js';
import { turnoverSummary } from '../turnover/turnover-summary.js';

const SNAPSHOT_READ = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;

export function getBalance(deps: WalletDeps, userId: User['id']) {
  return deps.drizzle.db.transaction(async (txn) => {
    const reading = await resolveWalletBalance(
      txn,
      userId,
      deps.platformConfig?.wallet?.defaultCurrency,
    );
    const [withLocks] = await withLockedFunds(deps, txn, userId, [reading]);
    return withLocks ?? reading;
  }, SNAPSHOT_READ);
}

export function getBalances(deps: WalletDeps, userId: User['id']) {
  return deps.drizzle.db.transaction(async (txn) => {
    const reading = await readWalletBalances(
      txn,
      userId,
      deps.platformConfig?.wallet?.defaultCurrency,
    );
    return { ...reading, balances: await withLockedFunds(deps, txn, userId, reading.balances) };
  }, SNAPSHOT_READ);
}

async function withLockedFunds<T extends { currency: string; balance: string }>(
  deps: WalletDeps,
  txn: DrizzleDb,
  userId: User['id'],
  balances: T[],
): Promise<(T & Partial<LockedFunds> & { bonusLocked?: string })[]> {
  const turnover = deps.turnover && turnoverOn(deps.turnover) ? deps.turnover : undefined;
  if ((!deps.bonusFundLocks && !turnover) || balances.length === 0) {
    return balances;
  }
  const locks = deps.bonusFundLocks
    ? await deps.bonusFundLocks.readLockedFunds(txn, {
        userId,
        balances: balances.map(({ currency, balance }) => ({
          currency: balanceKey(currency),
          realBalance: balance,
        })),
      })
    : [];
  if (!turnover) {
    return balances.map((balance, i) => ({ ...balance, ...locks[i] }));
  }
  const turnoverLocked = (await turnoverSummary(turnover, userId, txn)).locked;
  return balances.map((row, i) =>
    withTurnoverLock(row, locks[i] ?? { locked: MONEY_ZERO, free: row.balance }, turnoverLocked),
  );
}
